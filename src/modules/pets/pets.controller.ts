import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { CreatePetDto, PetDetailDto, PetDto, UpdatePetDto } from './dto/pet.dto';
import { BreedDto, PetCategoryDto } from './dto/pet-category.dto';
import { MAX_IMAGE_BYTES } from './image-file';
import { PetsService } from './pets.service';

@ApiTags('Pets')
@Controller('pet-categories')
export class PetCategoriesController {
  constructor(private readonly pets: PetsService) {}

  @Public()
  @Get()
  @ResponseMessage('Pet categories retrieved')
  @ApiOperation({ summary: 'List all pet categories (Dog, Cat, Bird, …)' })
  @ApiEnvelopedResponse(PetCategoryDto, {
    status: HttpStatus.OK,
    description: 'Categories',
    message: 'Pet categories retrieved',
    isArray: true,
  })
  list(): Promise<PetCategoryDto[]> {
    return this.pets.listCategories();
  }

  @Public()
  @Get(':categoryId/breeds')
  @ResponseMessage('Breeds retrieved')
  @ApiOperation({
    summary: 'Breeds for a species (for the breed picker; free text is also accepted)',
  })
  @ApiEnvelopedResponse(BreedDto, {
    status: HttpStatus.OK,
    description: 'Breeds',
    message: 'Breeds retrieved',
    isArray: true,
  })
  breeds(@Param('categoryId', new ParseUUIDPipe()) categoryId: string): Promise<BreedDto[]> {
    return this.pets.listBreeds(categoryId);
  }
}

const PET_ID = new ParseUUIDPipe();

@ApiTags('Pets')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@ApiErrorResponse(HttpStatus.NOT_FOUND, 'PET_NOT_FOUND')
@Controller('pets')
export class PetsController {
  constructor(private readonly pets: PetsService) {}

  @Post()
  @ResponseMessage('Pet created successfully')
  @ApiOperation({
    summary: 'Create a pet (screen 1: Basic)',
    description:
      'Name, category and breed are required; age, gender, weight, neutered status and passport details are optional. Upload the photo with `POST /pets/{id}/image`, then save screen 2 with `POST /pets/{id}/health-info`. The Free plan allows 1 pet; Pet Plus (and the trial) up to 10, enforced here.',
  })
  @ApiEnvelopedResponse(PetDto, {
    status: HttpStatus.CREATED,
    description: 'Created pet',
    message: 'Pet created successfully',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED or PET_CATEGORY_NOT_FOUND')
  @ApiErrorResponse(HttpStatus.PAYMENT_REQUIRED, 'PLAN_LIMIT_REACHED: upgrade to add more pets')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePetDto): Promise<PetDto> {
    return this.pets.create(user.workspaceId, user.userId, dto);
  }

  @Get()
  @ResponseMessage('Pets retrieved')
  @ApiOperation({ summary: 'List my pets' })
  @ApiEnvelopedResponse(PetDto, {
    status: HttpStatus.OK,
    description: 'Pets',
    message: 'Pets retrieved',
    isArray: true,
  })
  list(@CurrentUser() user: AuthUser): Promise<PetDto[]> {
    return this.pets.list(user.workspaceId, user.userId);
  }

  @Get(':petId')
  @ResponseMessage('Pet retrieved')
  @ApiOperation({ summary: 'Get a pet with its health info' })
  @ApiEnvelopedResponse(PetDetailDto, {
    status: HttpStatus.OK,
    description: 'Pet',
    message: 'Pet retrieved',
  })
  get(@CurrentUser() user: AuthUser, @Param('petId', PET_ID) petId: string): Promise<PetDetailDto> {
    return this.pets.get(user.workspaceId, user.userId, petId);
  }

  @Patch(':petId')
  @ResponseMessage('Pet updated')
  @ApiOperation({ summary: 'Update a pet' })
  @ApiEnvelopedResponse(PetDto, {
    status: HttpStatus.OK,
    description: 'Updated pet',
    message: 'Pet updated',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('petId', PET_ID) petId: string,
    @Body() dto: UpdatePetDto,
  ): Promise<PetDto> {
    return this.pets.update(user.workspaceId, user.userId, petId, dto);
  }

  @Delete(':petId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Pet deleted')
  @ApiOperation({ summary: 'Delete a pet (also stops its routines)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Pet deleted',
  })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('petId', PET_ID) petId: string,
  ): Promise<void> {
    await this.pets.remove(user.workspaceId, petId);
  }

  @Post(':petId/image')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ResponseMessage('Pet photo updated')
  @ApiOperation({ summary: 'Upload or replace the pet photo (JPEG, PNG or WebP, max 5 MB)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['image'],
      properties: { image: { type: 'string', format: 'binary' } },
    },
  })
  @ApiEnvelopedResponse(PetDto, {
    status: HttpStatus.OK,
    description: 'Updated pet',
    message: 'Pet photo updated',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'IMAGE_REQUIRED or UNSUPPORTED_IMAGE')
  @ApiErrorResponse(HttpStatus.PAYLOAD_TOO_LARGE, 'Image larger than 5 MB')
  uploadImage(
    @CurrentUser() user: AuthUser,
    @Param('petId', PET_ID) petId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<PetDto> {
    return this.pets.setImage(user.workspaceId, user.userId, petId, file);
  }

  @Delete(':petId/image')
  @ResponseMessage('Pet photo removed')
  @ApiOperation({ summary: 'Remove the pet photo' })
  @ApiEnvelopedResponse(PetDto, {
    status: HttpStatus.OK,
    description: 'Updated pet',
    message: 'Pet photo removed',
  })
  removeImage(
    @CurrentUser() user: AuthUser,
    @Param('petId', PET_ID) petId: string,
  ): Promise<PetDto> {
    return this.pets.removeImage(user.workspaceId, user.userId, petId);
  }
}
