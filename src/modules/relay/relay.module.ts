import { Module } from '@nestjs/common';
import { RelayApiModule } from '@/modules/relay/datasources/relay-api.module';
import { RelayDecodersModule } from '@/modules/relay/domain/relay-decoders.module';
import { RelayDomainModule } from '@/modules/relay/domain/relay.domain.module';
import { RelayController } from '@/modules/relay/routes/relay.controller';
import { FeesController } from '@/modules/relay/routes/fees.controller';
import { RelayService } from '@/modules/relay/routes/relay.service';
import { SanctionsController } from '@/modules/relay/routes/sanctions.controller';
import { SanctionsService } from '@/modules/relay/routes/sanctions.service';

@Module({
  imports: [RelayApiModule, RelayDecodersModule, RelayDomainModule],
  providers: [RelayService, SanctionsService],
  controllers: [RelayController, FeesController, SanctionsController],
})
export class RelayModule {}
