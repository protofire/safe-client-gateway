import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '@/datasources/db/v2/postgres-database.module';
import { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import { IPasskeysRepository } from '@/modules/passkeys/domain/passkeys.repository.interface';
import { PasskeysRepository } from '@/modules/passkeys/domain/passkeys.repository';
import { PasskeysController } from '@/modules/passkeys/routes/passkeys.controller';
import { PasskeysService } from '@/modules/passkeys/routes/passkeys.service';

@Module({
  imports: [PostgresDatabaseModuleV2, TypeOrmModule.forFeature([Passkey])],
  controllers: [PasskeysController],
  providers: [
    PasskeysService,
    { provide: IPasskeysRepository, useClass: PasskeysRepository },
  ],
})
export class PasskeysModule {}
