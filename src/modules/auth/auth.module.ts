import { Module } from '@nestjs/common';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { CaptchaVerifier } from '../../infrastructure/captcha/captcha.verifier';
import { AppleIdentityVerifier } from '../../infrastructure/identity/apple-identity.verifier';
import { GoogleIdentityVerifier } from '../../infrastructure/identity/google-identity.verifier';
import { AccountProvisioningService } from './account-provisioning.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { TokenService } from './token.service';
import { TwoFactorController } from './two-factor/two-factor.controller';
import { TwoFactorService } from './two-factor/two-factor.service';

@Module({
  controllers: [AuthController, TwoFactorController],
  providers: [
    AuthService,
    OtpService,
    TokenService,
    TwoFactorService,
    AccountProvisioningService,
    SuperAdminPolicy,
    CaptchaVerifier,
    GoogleIdentityVerifier,
    AppleIdentityVerifier,
  ],
  exports: [
    OtpService,
    TokenService,
    TwoFactorService,
    AccountProvisioningService,
    SuperAdminPolicy,
    CaptchaVerifier,
  ],
})
export class AuthModule {}
