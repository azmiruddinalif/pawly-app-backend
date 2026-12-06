import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FileVisibility } from '@prisma/client';
import { type Request, type Response } from 'express';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { badRequest, forbidden } from '../../common/exceptions/errors';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infrastructure/storage/object-storage';
import { UrlSigner } from '../../infrastructure/storage/url-signer';
import { CreateUploadDto, FileDto, UploadTicketDto } from './dto/file.dto';
import { FilesService } from './files.service';

@ApiTags('Files')
@Controller('files')
export class FilesController {
  constructor(
    private readonly files: FilesService,
    private readonly signer: UrlSigner,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  @Post('uploads')
  @ApiBearerAuth()
  @ResponseMessage('Upload URL created')
  @ApiOperation({
    summary: 'Start an upload (presigned URL)',
    description:
      'Returns a short-lived URL. PUT the raw bytes there with the returned headers, then call POST /files/{fileId}/complete. Medical, KYC and support files go to private storage and are only readable through signed URLs.',
  })
  @ApiEnvelopedResponse(UploadTicketDto, {
    status: HttpStatus.CREATED,
    description: 'Upload ticket',
    message: 'Upload URL created',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'FILE_TYPE_NOT_ALLOWED or FILE_TOO_LARGE')
  createUpload(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateUploadDto,
  ): Promise<UploadTicketDto> {
    return this.files.createUpload(user.userId, dto);
  }

  @Post(':id/complete')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Upload completed')
  @ApiOperation({
    summary: 'Finish an upload: checks size, real file type and (for documents) virus scan',
  })
  @ApiEnvelopedResponse(FileDto, {
    status: HttpStatus.OK,
    description: 'File ready',
    message: 'Upload completed',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'FILE_NOT_UPLOADED, FILE_TOO_LARGE, FILE_TYPE_NOT_ALLOWED or FILE_INFECTED',
  )
  complete(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<FileDto> {
    return this.files.complete(user.userId, id);
  }

  @Get(':id')
  @ApiBearerAuth()
  @ResponseMessage('File')
  @ApiOperation({ summary: 'Get one of your files (with a fresh signed URL if private)' })
  @ApiEnvelopedResponse(FileDto, { status: HttpStatus.OK, description: 'File', message: 'File' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<FileDto> {
    return this.files.getForOwner(user.userId, id);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @ResponseMessage('File deleted')
  @ApiOperation({ summary: 'Delete one of your files' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'File deleted',
  })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.files.deleteForOwner(user.userId, id);
  }

  // ─── Local storage driver endpoints (signed URLs; unused with S3) ─────────────

  @Public()
  @Put('local/:token')
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async localUpload(@Param('token') token: string, @Req() request: Request): Promise<{ ok: true }> {
    const claims = this.signer.verify<{ op: string; v: FileVisibility; key: string; ct: string }>(
      token,
    );
    if (claims?.op !== 'put')
      throw forbidden('UPLOAD_URL_INVALID', 'Upload URL is invalid or expired');
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
      throw badRequest('FILE_EMPTY', 'Send the file bytes as the request body');
    }
    await this.storage.put(claims.v, claims.key, request.body, claims.ct);
    return { ok: true };
  }

  @Public()
  @Get('local/:token')
  @ApiExcludeEndpoint()
  async localDownload(@Param('token') token: string, @Res() response: Response): Promise<void> {
    const claims = this.signer.verify<{ op: string; v: FileVisibility; key: string; fn?: string }>(
      token,
    );
    if (claims?.op !== 'get')
      throw forbidden('DOWNLOAD_URL_INVALID', 'Download URL is invalid or expired');
    const body = await this.storage.get(claims.v, claims.key);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (claims.fn) {
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${claims.fn.replace(/[^\w.-]/g, '_')}"`,
      );
    }
    response.type(claims.key.split('.').pop() ?? 'bin').send(body);
  }
}
