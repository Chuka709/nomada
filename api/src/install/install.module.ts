import { Module } from '@nestjs/common';
import { InstallerActivationController } from './activation.controller';
import { InstallController } from './install.controller';
import { InstallerIdp } from './installer-idp';
import { InstallationJobsController } from './jobs.controller';

@Module({
  controllers: [InstallationJobsController, InstallerActivationController, InstallController],
  providers: [InstallerIdp],
})
export class InstallModule {}
