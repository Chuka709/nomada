import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { StorageModule } from '../storage/storage.module';
import { InstallerActivationController } from './activation.controller';
import { InstallController } from './install.controller';
import { InstallerIdp } from './installer-idp';
import { InstallationJobsController } from './jobs.controller';
import { InstallationResultController } from './result.controller';
import { InstallWorkController } from './work.controller';

@Module({
  imports: [ClickHouseModule, StorageModule],
  controllers: [
    InstallationJobsController,
    InstallationResultController,
    InstallerActivationController,
    InstallController,
    InstallWorkController,
  ],
  providers: [InstallerIdp],
})
export class InstallModule {}
