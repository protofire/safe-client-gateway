import { Module } from '@nestjs/common';
import { TransactionApiManagerModule } from '@/domain/interfaces/transaction-api.manager.interface';
import { SafeRepositoryModule } from '@/modules/safe/domain/safe.repository.interface';
import { IEstimationsRepository } from '@/modules/estimations/domain/estimations.repository.interface';
import { EstimationsRepository } from '@/modules/estimations/domain/estimations.repository';
import { EstimationsController } from '@/modules/estimations/routes/estimations.controller';
import { EstimationsService } from '@/modules/estimations/routes/estimations.service';
import { AuthModule } from '@/modules/auth/auth.module';
import { AuthGuard } from '@/modules/auth/routes/guards/auth.guard';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import { PrivateQueueModule } from '@/modules/private-queue/private-queue.module';

@Module({
  imports: [
    AuthModule,
    PrivateQueueModule,
    TransactionApiManagerModule,
    SafeRepositoryModule,
  ],
  providers: [
    AnonymousFallbackAuthGuard,
    AuthGuard,
    {
      provide: IEstimationsRepository,
      useClass: EstimationsRepository,
    },
    EstimationsService,
  ],
  controllers: [EstimationsController],
  exports: [IEstimationsRepository],
})
export class EstimationsModule {}
