import { Module } from '@nestjs/common';
import { CaptchaVerifier } from '../../infrastructure/captcha/captcha.verifier';
import { AppleIdentityVerifier } from '../../infrastructure/identity/apple-identity.verifier';
import { GoogleIdentityVerifier } from '../../infrastructure/identity/google-identity.verifier';
import { AccountProvisioningService } from './account-provisioning.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { TokenService } from './token.service';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    TokenService,
    AccountProvisioningService,
    CaptchaVerifier,
    GoogleIdentityVerifier,
    AppleIdentityVerifier,
  ],
  exports: [OtpService, TokenService],
})
export class AuthModule {}
