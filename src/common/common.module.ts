import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit/audit.service';
import { AuditedInterceptor } from './audit/audited.interceptor';
import { FieldCipher } from './security/field-cipher';
import { SettingsService } from './settings/settings.service';

@Global()
@Module({
  providers: [AuditService, AuditedInterceptor, FieldCipher, SettingsService],
  exports: [AuditService, AuditedInterceptor, FieldCipher, SettingsService],
})
export class CommonModule {}
