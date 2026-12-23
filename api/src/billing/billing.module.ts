import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { InvoicesController } from './invoices.controller';

@Module({ controllers: [BillingController, InvoicesController] })
export class BillingModule {}
