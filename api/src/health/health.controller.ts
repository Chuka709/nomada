import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/principal';
import { DatabaseService } from '../db/database.service';

// Tenant-гүй, нэвтрэлтгүй: зөвхөн процесс ба сангийн холболтыг шалгана (Kubernetes probe).
@Public()
@Controller('healthz')
export class HealthController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.db.ping();
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }
}
