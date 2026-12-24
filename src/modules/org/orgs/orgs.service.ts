import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ActivityLog } from '@/modules/org/activity/activity-log.service';
import { AuthService } from '@/modules/org/auth/auth.service';
import type { OrgSession } from '@/modules/org/auth/decorators';
import { Clock, type IClock } from '@/modules/org/common/clock';
import { FieldEncryptionService } from '@/modules/org/crypto/field-encryption.service';
import { RateLimiter } from '@/modules/org/common/rate-limiter';
import { OrgTransaction } from '@/modules/org/db/org-transaction';
import { SecurityNotifier } from '@/modules/org/mail/security-notifier';
import {
  conflict,
  lockOrgs,
  mapLastAdmin,
  recheckPermission,
} from '@/modules/org/orgs/org-lock';
import { person, type PersonRef } from '@/modules/org/members/person';
import type { Actor } from '@/modules/org/orgs/parse';
import { PermissionResolver } from '@/modules/org/permissions/permission.resolver';
import { PERMISSIONS } from '@/modules/org/permissions/permissions';

export const MAX_ORGS_PER_USER = 10;
export const PURGE_AFTER_DAYS = 30;
// attempts, failed ones included: 2x the org limit, so create/delete churn
// stays bounded (item 7)
const ORG_CREATES_PER_USER_PER_HOUR = 20;
// delete and restore together, all attempts: each delete mails every admin;
// real use is a handful, 10 stops a delete/restore loop from spamming them
const ORG_DELETES_RESTORES_PER_USER_PER_HOUR = 10;
const DAY_MS = 24 * 3600 * 1000;

export type OrgListItem = {
  id: string;
  name: string;
  status: 'active' | 'deleted';
  myStatus: 'active' | 'invited';
  purgeAfter?: string;
  /** `myStatus: 'active'` only */
  myRole?: string | null;
  safesCount?: number;
  /** active members */
  membersCount?: number;
  /** `myStatus: 'invited'` only */
  invitation?: {
    invitedBy: { displayName: string | null; identity: string | null } | null;
    expiresAt: string;
    /** the caller's own invited wallet or email, unmasked */
    target: string;
  };
};

export type OrgView = {
  id: string;
  name: string;
  status: 'active' | 'deleted';
  createdAt: string;
  purgeAfter: string | null;
};

const MATCHES_WALLET = `i.target_wallet IN (SELECT wallet_address FROM identities WHERE user_id = $1 AND kind = 'wallet')`;

/**
 * Invitation `i` is addressed to any identity of the caller ($1 = user id).
 * A linked email may be stale (the mailbox has a new owner), so on its own
 * this is enough only together with the mailed token.
 */
export const MATCHES_CALLER = `(
  ${MATCHES_WALLET}
  OR i.target_email_hash IN (SELECT email_hash FROM identities WHERE user_id = $1 AND kind = 'oidc'))`;

/**
 * Without the token: any wallet of the caller ($1 = user id), but an email
 * only through the identity session $4 signed in with.
 * Accepted residual: a Google account on a third-party address keeps matching
 * after its mailbox is lost; Google does not re-verify the address.
 */
export const MATCHES_SESSION = `(
  ${MATCHES_WALLET}
  OR i.target_email_hash = (SELECT idn.email_hash FROM sessions s
    JOIN identities idn ON idn.id = s.identity_id AND idn.user_id = s.user_id AND idn.kind = 'oidc'
    WHERE s.id = $4 AND s.user_id = $1))`;

/**
 * Locks the user row (NO KEY UPDATE: member inserts referencing it still
 * proceed) and checks the orgs-per-user limit (spec §8) under that lock.
 */
export async function assertOrgLimit(
  em: EntityManager,
  userId: string,
): Promise<void> {
  await em.query(`SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, [
    userId,
  ]);
  const [{ count }]: Array<{ count: number }> = await em.query(
    `SELECT count(*)::int AS count FROM members m
     JOIN organizations o ON o.id = m.org_id
     WHERE m.user_id = $1 AND m.status = 'active' AND o.status = 'active'`,
    [userId],
  );
  if (count >= MAX_ORGS_PER_USER) {
    throw conflict(
      'org_limit',
      `A user can belong to at most ${MAX_ORGS_PER_USER} organizations`,
    );
  }
}

@Injectable()
export class OrgsService {
  constructor(
    private readonly tx: OrgTransaction,
    private readonly activity: ActivityLog,
    private readonly resolver: PermissionResolver,
    private readonly notifier: SecurityNotifier,
    private readonly rateLimiter: RateLimiter,
    private readonly auth: AuthService,
    private readonly encryption: FieldEncryptionService,
    @Inject(Clock) private readonly clock: IClock,
  ) {}

  async create(name: string, by: Actor): Promise<OrgView> {
    // before any side effect, the rate-limit counter included
    if (!(await this.auth.canCreateOrganization(by.userId))) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'org_create_not_allowed',
        message:
          'Creating organizations is limited during the beta. Ask an existing organization to invite you, or contact Protofire to get access.',
      });
    }
    await this.rateLimiter.enforce(
      `orgs:create:user:${by.userId}`,
      ORG_CREATES_PER_USER_PER_HOUR,
      3600,
    );
    return this.tx.runInOrgTx(async (em) => {
      await assertOrgLimit(em, by.userId);
      const [org]: Array<OrgView> = await em.query(
        `INSERT INTO organizations (name) VALUES ($1)
         RETURNING id, name, status, created_at AS "createdAt", purge_after AS "purgeAfter"`,
        [name],
      );
      const [{ id: memberId }] = await em.query(
        `INSERT INTO members (org_id, user_id, status) VALUES ($1, $2, 'active') RETURNING id`,
        [org.id, by.userId],
      );
      // the creator gets the system role that grants every permission
      // (permissions as data: no role key in code)
      const [role]: Array<{ id: string }> = await em.query(
        `SELECT id FROM roles WHERE org_id IS NULL AND permissions @> $1::text[]
         ORDER BY version DESC, id LIMIT 1`,
        [[...PERMISSIONS]],
      );
      await em.query(
        `INSERT INTO role_bindings (member_id, role_id) VALUES ($1, $2)`,
        [memberId, role.id],
      );
      await this.activity.record(em, {
        orgId: org.id,
        actorUserId: by.userId,
        type: 'org.created',
        payload: { name },
        ip: by.ip,
        userAgent: by.userAgent,
      });
      return serialize(org);
    });
  }

  /**
   * Orgs where the caller is active, plus pending invitations to one of
   * their wallets or to the email this session signed in with. With
   * `includeDeleted`, also deleted orgs where they hold `org.delete`.
   */
  async list(
    session: Pick<OrgSession, 'userId' | 'sessionId'>,
    includeDeleted: boolean,
  ): Promise<Array<OrgListItem>> {
    const { rows, inviters } = await this.tx.runInOrgTx(async (em) => {
      const rows: Array<{
        id: string;
        name: string;
        status: 'active' | 'deleted';
        myStatus: 'active' | 'invited';
        purgeAfter: Date | null;
        myRole: string | null;
        safesCount: number | null;
        membersCount: number | null;
        invitedBy: string | null;
        expiresAt: Date | null;
        targetWallet: string | null;
        targetEmailEncrypted: string | null;
      }> = await em.query(
        `SELECT o.id, o.name, o.status, 'active' AS "myStatus", o.purge_after AS "purgeAfter",
           (SELECT r.key FROM role_bindings rb JOIN roles r ON r.id = rb.role_id
             WHERE rb.member_id = m.id AND rb.scope = 'org'
               AND (r.org_id IS NULL OR r.org_id = m.org_id)
             ORDER BY r.key LIMIT 1) AS "myRole",
           (SELECT count(*)::int FROM linked_safes ls WHERE ls.org_id = o.id) AS "safesCount",
           (SELECT count(*)::int FROM members x JOIN users u ON u.id = x.user_id AND u.status = 'active'
             WHERE x.org_id = o.id AND x.status = 'active') AS "membersCount",
           NULL::uuid AS "invitedBy", NULL::timestamptz AS "expiresAt",
           NULL::text AS "targetWallet", NULL::text AS "targetEmailEncrypted"
         FROM members m JOIN organizations o ON o.id = m.org_id
         WHERE m.user_id = $1 AND m.status = 'active'
           AND (o.status = 'active' OR ($2 AND EXISTS (
             SELECT 1 FROM role_bindings rb JOIN roles r ON r.id = rb.role_id
             WHERE rb.member_id = m.id AND rb.scope = 'org'
               AND (r.org_id IS NULL OR r.org_id = m.org_id)
               AND 'org.delete' = ANY(r.permissions))))
         UNION ALL
         -- one row per org: the newest invitation, the one accept-by-id answers
         SELECT * FROM (
           SELECT DISTINCT ON (o.id) o.id, o.name, o.status, 'invited', NULL::timestamptz,
             NULL, NULL::int, NULL::int, i.invited_by, i.expires_at,
             i.target_wallet::text, i.target_email_encrypted
           FROM invitations i
           JOIN members m ON m.id = i.member_id AND m.status = 'invited'
           JOIN organizations o ON o.id = i.org_id AND o.status = 'active'
           WHERE i.accepted_at IS NULL AND i.declined_at IS NULL AND i.expires_at > $3
             AND ${MATCHES_SESSION}
             AND NOT EXISTS (SELECT 1 FROM members x WHERE x.org_id = o.id AND x.user_id = $1 AND x.status = 'active')
           ORDER BY o.id, i.created_at DESC, i.id) invited
         ORDER BY name, id`,
        [session.userId, includeDeleted, this.clock.now(), session.sessionId],
      );
      // per org: an inviter's name shows only while they are its member
      const inviters = new Map<string, PersonRef | null>();
      for (const r of rows) {
        if (r.invitedBy) {
          inviters.set(
            r.id,
            await person(em, this.encryption, r.id, r.invitedBy),
          );
        }
      }
      return { rows, inviters };
    });
    return rows.map((r) => {
      const inviter = inviters.get(r.id);
      return {
        id: r.id,
        name: r.name,
        status: r.status,
        myStatus: r.myStatus,
        ...(r.status === 'deleted' && r.purgeAfter
          ? { purgeAfter: new Date(r.purgeAfter).toISOString() }
          : {}),
        ...(r.myStatus === 'active'
          ? {
              myRole: r.myRole,
              safesCount: r.safesCount ?? 0,
              membersCount: r.membersCount ?? 0,
            }
          : {
              invitation: {
                invitedBy: inviter
                  ? {
                      displayName: inviter.displayName,
                      identity: inviter.identity,
                    }
                  : null,
                expiresAt: new Date(r.expiresAt!).toISOString(),
                target:
                  r.targetWallet ??
                  this.encryption.decrypt(r.targetEmailEncrypted!),
              },
            }),
      };
    });
  }

  async get(orgId: string): Promise<OrgView> {
    const [org]: Array<OrgView> = await this.tx.runInOrgTx((em) =>
      em.query(
        `SELECT id, name, status, created_at AS "createdAt", purge_after AS "purgeAfter"
         FROM organizations WHERE id = $1`,
        [orgId],
      ),
    );
    if (!org) throw new NotFoundException();
    return serialize(org);
  }

  async rename(orgId: string, name: string, by: Actor): Promise<OrgView> {
    return this.tx.runInOrgTx(async (em) => {
      await lockOrgs(em, [orgId]);
      await recheckPermission(
        this.resolver,
        em,
        orgId,
        by.userId,
        'org.update',
      );
      const [before]: Array<{ name: string }> = await em.query(
        `SELECT name FROM organizations WHERE id = $1 AND status = 'active'`,
        [orgId],
      );
      if (!before) throw new NotFoundException();
      // UPDATE … RETURNING resolves to [rows, affected] in TypeORM's postgres driver
      const [[org]]: [Array<OrgView>, number] = await em.query(
        `UPDATE organizations SET name = $2, updated_at = $3 WHERE id = $1
         RETURNING id, name, status, created_at AS "createdAt", purge_after AS "purgeAfter"`,
        [orgId, name, this.clock.now()],
      );
      if (before.name !== name) {
        await this.activity.record(em, {
          orgId,
          actorUserId: by.userId,
          type: 'org.renamed',
          payload: { from: before.name, to: name },
          ip: by.ip,
          userAgent: by.userAgent,
        });
      }
      return serialize(org);
    });
  }

  /** Soft delete: hidden from members, restorable until `purge_after`. */
  async delete(orgId: string, by: Actor): Promise<OrgView> {
    await this.limitDeleteRestore(by.userId);
    const now = this.clock.now();
    const deleted = await this.tx.runInOrgTx(async (em) => {
      await lockOrgs(em, [orgId]);
      await recheckPermission(
        this.resolver,
        em,
        orgId,
        by.userId,
        'org.delete',
      );
      const [[org]]: [Array<OrgView>, number] = await em.query(
        `UPDATE organizations
         SET status = 'deleted', deleted_at = $2, purge_after = $3, updated_at = $2
         WHERE id = $1 AND status = 'active'
         RETURNING id, name, status, created_at AS "createdAt", purge_after AS "purgeAfter"`,
        [orgId, now, new Date(now.getTime() + PURGE_AFTER_DAYS * DAY_MS)],
      );
      if (!org) throw new NotFoundException();
      await this.activity.record(em, {
        orgId,
        actorUserId: by.userId,
        type: 'org.deleted',
        ip: by.ip,
        userAgent: by.userAgent,
      });
      return serialize(org);
    });
    await this.notifier.notify(orgId, { kind: 'org_deleted' });
    return deleted;
  }

  /**
   * Amendment A10: locks the row (a running purge holds it FOR UPDATE, so
   * this waits and then finds it gone) and restores only before `purge_after`.
   */
  async restore(orgId: string, by: Actor): Promise<OrgView> {
    await this.limitDeleteRestore(by.userId);
    const now = this.clock.now();
    try {
      return await this.tx.runInOrgTx(async (em) => {
        const [locked]: Array<{ status: string; purgeAfter: Date | null }> =
          await em.query(
            `SELECT status, purge_after AS "purgeAfter" FROM organizations
             WHERE id = $1 FOR UPDATE`,
            [orgId],
          );
        if (
          !locked ||
          locked.status !== 'deleted' ||
          !locked.purgeAfter ||
          new Date(locked.purgeAfter) <= now
        ) {
          throw new NotFoundException();
        }
        await recheckPermission(
          this.resolver,
          em,
          orgId,
          by.userId,
          'org.delete',
          {
            allowDeleted: true,
          },
        );
        // the restored org counts again towards the admin's org limit
        await assertOrgLimit(em, by.userId);
        const [[org]]: [Array<OrgView>, number] = await em.query(
          `UPDATE organizations
           SET status = 'active', deleted_at = NULL, purge_after = NULL, updated_at = $2
           WHERE id = $1
           RETURNING id, name, status, created_at AS "createdAt", purge_after AS "purgeAfter"`,
          [orgId, now],
        );
        await this.activity.record(em, {
          orgId,
          actorUserId: by.userId,
          type: 'org.restored',
          ip: by.ip,
          userAgent: by.userAgent,
        });
        return serialize(org);
      });
    } catch (error) {
      // restoring an org whose admins all left meanwhile: the trigger refuses
      return mapLastAdmin(error);
    }
  }

  private limitDeleteRestore(userId: string): Promise<void> {
    return this.rateLimiter.enforce(
      `orgs:delete-restore:user:${userId}`,
      ORG_DELETES_RESTORES_PER_USER_PER_HOUR,
      3600,
    );
  }
}

function serialize(org: OrgView): OrgView {
  return {
    id: org.id,
    name: org.name,
    status: org.status,
    createdAt: new Date(org.createdAt).toISOString(),
    purgeAfter: org.purgeAfter ? new Date(org.purgeAfter).toISOString() : null,
  };
}
