import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService, StorageDriver, VirusScanner } from '../../config/environment';
import { FILE_STORAGE } from './file-storage';
import { LocalObjectStorage } from './local-object.storage';
import { OBJECT_STORAGE, type ObjectStorage } from './object-storage';
import { PublicFileStorage } from './public-file.storage';
import { S3ObjectStorage } from './s3-object.storage';
import { UrlSigner } from './url-signer';
import { ClamAvScanner, NoopVirusScanner, VIRUS_SCANNER } from './virus-scanner';

export function privateUploadDir(uploadDir: string): string {
  return `${uploadDir.replace(/[\\/]+$/, '')}-private`;
}

function createObjectStorage(config: AppConfigService, signer: UrlSigner): ObjectStorage {
  if (config.get('STORAGE_DRIVER', { infer: true }) === StorageDriver.S3) {
    return new S3ObjectStorage({
      region: config.get('S3_REGION', { infer: true }),
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      accessKeyId: config.get('S3_ACCESS_KEY_ID', { infer: true }),
      secretAccessKey: config.get('S3_SECRET_ACCESS_KEY', { infer: true }),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
      publicBucket: config.get('S3_PUBLIC_BUCKET', { infer: true }),
      privateBucket: config.get('S3_PRIVATE_BUCKET', { infer: true }),
      cdnBaseUrl: config.get('CDN_BASE_URL', { infer: true }),
    });
  }
  const uploadDir = config.get('UPLOAD_DIR', { infer: true });
  return new LocalObjectStorage(
    uploadDir,
    privateUploadDir(uploadDir),
    config.get('PUBLIC_BASE_URL', { infer: true }),
    signer,
  );
}

@Global()
@Module({
  providers: [
    {
      provide: UrlSigner,
      inject: [ConfigService],
      useFactory: (config: AppConfigService) =>
        new UrlSigner(config.get('JWT_ACCESS_SECRET', { infer: true })),
    },
    {
      provide: OBJECT_STORAGE,
      inject: [ConfigService, UrlSigner],
      useFactory: createObjectStorage,
    },
    {
      provide: FILE_STORAGE,
      inject: [OBJECT_STORAGE],
      useFactory: (storage: ObjectStorage) => new PublicFileStorage(storage),
    },
    {
      provide: VIRUS_SCANNER,
      inject: [ConfigService],
      useFactory: (config: AppConfigService) =>
        config.get('VIRUS_SCANNER', { infer: true }) === VirusScanner.ClamAv
          ? new ClamAvScanner(
              config.get('CLAMAV_HOST', { infer: true }),
              config.get('CLAMAV_PORT', { infer: true }),
            )
          : new NoopVirusScanner(),
    },
  ],
  exports: [OBJECT_STORAGE, FILE_STORAGE, VIRUS_SCANNER, UrlSigner],
})
export class StorageModule {}
