import { Module } from '@nestjs/common';
import { AuthModule } from '@/modules/auth/auth.module';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import { AuthGuard } from '@/modules/auth/routes/guards/auth.guard';
import { PrivateQueueRepositoryModule } from '@/modules/private-queue/domain/private-queue.repository.interface';
import { PrivateQueueAccessService } from '@/modules/private-queue/routes/private-queue-access.service';
import { PrivateQueueCacheControlInterceptor } from '@/modules/private-queue/routes/private-queue-cache-control.interceptor';
import { PrivateQueueController } from '@/modules/private-queue/routes/private-queue.controller';
import { SafeRepositoryModule } from '@/modules/safe/domain/safe.repository.interface';

@Module({
  imports: [AuthModule, PrivateQueueRepositoryModule, SafeRepositoryModule],
  controllers: [PrivateQueueController],
  providers: [
    AnonymousFallbackAuthGuard,
    AuthGuard,
    PrivateQueueAccessService,
    PrivateQueueCacheControlInterceptor,
  ],
  exports: [
    PrivateQueueAccessService,
    PrivateQueueCacheControlInterceptor,
    PrivateQueueRepositoryModule,
  ],
})
export class PrivateQueueModule {}
