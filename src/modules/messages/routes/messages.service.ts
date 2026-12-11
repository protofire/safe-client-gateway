import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DataSourceError } from '@/domain/errors/data-source.error';
import groupBy from 'lodash/groupBy';
import { Message as DomainMessage } from '@/modules/messages/domain/entities/message.entity';
import { MessagesRepository } from '@/modules/messages/domain/messages.repository';
import { IMessagesRepository } from '@/modules/messages/domain/messages.repository.interface';
import { SafeRepository } from '@/modules/safe/domain/safe.repository';
import { ISafeRepository } from '@/modules/safe/domain/safe.repository.interface';
import { DateLabel } from '@/routes/common/entities/date-label.entity';
import { Page } from '@/routes/common/entities/page.entity';
import {
  PaginationData,
  cursorUrlFromLimitAndOffset,
} from '@/routes/common/pagination/pagination.data';
import { CreateMessageDto } from '@/modules/messages/routes/entities/create-message.dto.entity';
import { MessageItem } from '@/modules/messages/routes/entities/message-item.entity';
import { Message } from '@/modules/messages/routes/entities/message.entity';
import { UpdateMessageSignatureDto } from '@/modules/messages/routes/entities/update-message-signature.entity';
import { MessageMapper } from '@/modules/messages/routes/mappers/message-mapper';
import { LoggingService, ILoggingService } from '@/logging/logging.interface';
import { LogType } from '@/domain/common/entities/log-type.entity';
import type { Address, Hash } from 'viem';
import type { PrivateQueueCaller } from '@/modules/private-queue/routes/entities/private-queue-caller.entity';
import {
  hiddenNotFoundError,
  type PendingAccess,
  PrivateQueueAccessService,
} from '@/modules/private-queue/routes/private-queue-access.service';

/**
 * Route names used in the private queue logs.
 */
const PrivateQueueRoute = {
  Message: 'messages/:messageHash',
  Messages: 'safes/:safeAddress/messages',
  CreateMessage: 'safes/:safeAddress/messages (create)',
  Signatures: 'messages/:messageHash/signatures',
} as const;

@Injectable()
export class MessagesService {
  constructor(
    @Inject(IMessagesRepository)
    private readonly messagesRepository: MessagesRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: SafeRepository,
    private readonly messageMapper: MessageMapper,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    private readonly privateQueueAccessService: PrivateQueueAccessService,
  ) {}

  async getMessageByHash(args: {
    chainId: string;
    messageHash: Hash;
    caller: PrivateQueueCaller;
  }): Promise<Message> {
    const message = await this.getMessageForCaller(args);
    const safe = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: message.safe,
    });
    return this.messageMapper.mapMessage(args.chainId, message, safe);
  }

  async getMessagesBySafe(args: {
    chainId: string;
    safeAddress: Address;
    paginationData: PaginationData;
    routeUrl: Readonly<URL>;
    caller: PrivateQueueCaller;
  }): Promise<Page<DateLabel | MessageItem>> {
    const access = await this.privateQueueAccessService.getCallerAccess({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    if (access === 'hidden') {
      return { count: 0, next: null, previous: null, results: [] };
    }
    const [safe, page] = await Promise.all([
      this.safeRepository.getSafe({
        chainId: args.chainId,
        address: args.safeAddress,
      }),
      this.messagesRepository.getMessagesBySafe({
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        limit: args.paginationData.limit,
        offset: args.paginationData.offset,
      }),
    ]);
    this.logWouldHide({
      access,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      route: PrivateQueueRoute.Messages,
      count: page.count ?? page.results.length,
    });
    const nextURL = cursorUrlFromLimitAndOffset(args.routeUrl, page.next);
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      page.previous,
    );
    const groups = this.getOrderedGroups(page.results);

    const labelledGroups = await Promise.all(
      groups.map(async ([timestamp, messages]) => {
        const messageItems = await this.messageMapper.mapMessageItems(
          args.chainId,
          messages,
          safe,
        );

        return [new DateLabel(timestamp), ...messageItems];
      }),
    );

    return {
      count: page.count,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results: labelledGroups.flat(),
    };
  }

  /**
   * Groups messages by creation day. For each group, a tuple containing
   * [timestamp, message[]] is returned. Each tuple contains the UTC start
   * of the day the messages were created, and the messages created in
   * that UTC date.
   *
   * Tuples are in descending order (by timestamp).
   *
   * @param messages messages to group
   * @returns ordered tuples containing [timestamp, message[]]
   */
  private getOrderedGroups(
    messages: Array<DomainMessage>,
  ): Array<[number, Array<DomainMessage>]> {
    const groups = groupBy(messages, (m) =>
      Date.UTC(
        m.created.getUTCFullYear(),
        m.created.getUTCMonth(),
        m.created.getUTCDate(),
      ),
    );

    return (
      Object.keys(groups)
        // We first sort the groups in descending order (most recent first)
        .sort((day1, day2) => day2.localeCompare(day1))
        // For each group we create a tuple of the timestamp of the day
        // with the messages for that day sorted by creation in descending order
        .map((groupKey) => {
          const sortedMessages = groups[groupKey].sort((m1, m2) => {
            return m2.created.getTime() - m1.created.getTime();
          });
          return [Number(groupKey), sortedMessages];
        })
    );
  }

  async createMessage(args: {
    chainId: string;
    safeAddress: Address;
    createMessageDto: CreateMessageDto;
    caller: PrivateQueueCaller;
  }): Promise<unknown> {
    const access =
      await this.privateQueueAccessService.assertCallerCanWriteMessages({
        caller: args.caller,
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        route: PrivateQueueRoute.CreateMessage,
      });
    this.logProposeMessage({ ...args, access });
    return await this.messagesRepository.createMessage({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      message: args.createMessageDto.message,
      safeAppId: args.createMessageDto.safeAppId,
      origin: args.createMessageDto.origin,
      signature: args.createMessageDto.signature,
    });
  }

  async updateMessageSignature(args: {
    chainId: string;
    messageHash: Hash;
    updateMessageSignatureDto: UpdateMessageSignatureDto;
    caller: PrivateQueueCaller;
  }): Promise<unknown> {
    const message = await this.messagesRepository.getMessageByHash(args);
    await this.privateQueueAccessService.assertCallerCanWriteMessages({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: message.safe,
      route: PrivateQueueRoute.Signatures,
    });
    return await this.messagesRepository.updateMessageSignature({
      chainId: args.chainId,
      messageHash: args.messageHash,
      signature: args.updateMessageSignatureDto.signature,
    });
  }

  /**
   * Gets the message, unless it belongs to a Safe whose messages are hidden
   * from the caller.
   */
  private async getMessageForCaller(args: {
    chainId: string;
    messageHash: Hash;
    caller: PrivateQueueCaller;
  }): Promise<DomainMessage> {
    // Cached: only the Safe of the message is needed, and it never changes
    const message = await this.messagesRepository
      .getMessageByHash(args)
      .catch((error: unknown) => {
        // An unknown message carries the headers of a hidden one
        if (
          error instanceof DataSourceError &&
          error.code === HttpStatus.NOT_FOUND
        ) {
          args.caller.setPrivateCacheHeaders();
        }
        throw error;
      });
    const access = await this.privateQueueAccessService.getCallerAccess({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: message.safe,
    });
    if (access === 'hidden') {
      throw hiddenNotFoundError();
    }
    // Messages of a private queue chain are read past the cache: the event
    // that replaces the message events of a private Safe carries no message
    // hash, and a switch of the Safe deletes them without events. The chain,
    // not the caller's access, decides (see TransactionsService.bypassesCache)
    if (
      access === 'public' &&
      !(await this.privateQueueAccessService.isPrivateQueueChain(args.chainId))
    ) {
      return message;
    }
    this.logWouldHide({
      access,
      chainId: args.chainId,
      safeAddress: message.safe,
      route: PrivateQueueRoute.Message,
      count: 1,
    });
    return this.messagesRepository.getMessageByHashWithNoCache(args);
  }

  private logWouldHide(args: {
    access: PendingAccess;
    chainId: string;
    safeAddress: Address;
    route: string;
    count: number;
  }): void {
    const { access, ...log } = args;
    if (access === 'would_hide' && log.count > 0) {
      this.privateQueueAccessService.logWouldHide(log);
    }
  }

  private logProposeMessage(args: {
    chainId: string;
    safeAddress: Address;
    createMessageDto: CreateMessageDto;
    access: PendingAccess;
  }): void {
    this.loggingService.info({
      safeAddress: args.safeAddress,
      chainId: args.chainId,
      // Logs about a private Safe do not carry its messages
      ...(args.access === 'public' && { message: args.createMessageDto }),
      type: LogType.MessagePropose,
    });
  }
}
