import { Module } from '@nestjs/common';
import { AddressInfoModule } from '@/routes/common/address-info/address-info.module';
import { TransactionApiManagerModule } from '@/domain/interfaces/transaction-api.manager.interface';
import { SafeRepositoryModule } from '@/modules/safe/domain/safe.repository.interface';
import { SafeAppsModule } from '@/modules/safe-apps/safe-apps.module';
import { IMessagesRepository } from '@/modules/messages/domain/messages.repository.interface';
import { MessagesRepository } from '@/modules/messages/domain/messages.repository';
import { MessageVerifierHelper } from '@/modules/messages/domain/helpers/message-verifier.helper';
import { MessagesController } from '@/modules/messages/routes/messages.controller';
import { MessagesService } from '@/modules/messages/routes/messages.service';
import { MessageMapper } from '@/modules/messages/routes/mappers/message-mapper';
import { AuthModule } from '@/modules/auth/auth.module';
import { AuthGuard } from '@/modules/auth/routes/guards/auth.guard';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import { PrivateQueueModule } from '@/modules/private-queue/private-queue.module';

@Module({
  imports: [
    AddressInfoModule,
    AuthModule,
    PrivateQueueModule,
    TransactionApiManagerModule,
    SafeRepositoryModule,
    SafeAppsModule,
  ],
  providers: [
    {
      provide: IMessagesRepository,
      useClass: MessagesRepository,
    },
    AnonymousFallbackAuthGuard,
    AuthGuard,
    MessageVerifierHelper,
    MessagesService,
    MessageMapper,
  ],
  controllers: [MessagesController],
  exports: [IMessagesRepository],
})
export class MessagesModule {}
