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
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReviewTarget } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import {
  AdminReviewDto,
  AdminReviewQueryDto,
  CreateProductReviewDto,
  CreateSellerReviewDto,
  CreateVetReviewDto,
  ModerateReviewDto,
  ReplyReviewDto,
  ReportReviewDto,
  ReviewDto,
  ReviewPageDto,
  ReviewQueryDto,
  UpdateReviewDto,
} from './dto/review.dto';
import { ReviewsService } from './reviews.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Reviews')
@Controller()
export class PublicReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Public()
  @Get('vets/:vetId/reviews')
  @ResponseMessage('Reviews retrieved')
  @ApiOperation({ summary: 'Published reviews of a vet with the rating distribution' })
  @ApiEnvelopedResponse(ReviewPageDto, {
    status: HttpStatus.OK,
    description: 'Reviews',
    message: 'Reviews retrieved',
  })
  vet(@Param('vetId', UUID) id: string, @Query() query: ReviewQueryDto): Promise<ReviewPageDto> {
    return this.reviews.listFor(ReviewTarget.VET, id, query, null);
  }

  @Public()
  @Get('products/:productId/reviews')
  @ResponseMessage('Reviews retrieved')
  @ApiEnvelopedResponse(ReviewPageDto, {
    status: HttpStatus.OK,
    description: 'Reviews',
    message: 'Reviews retrieved',
  })
  @ApiOperation({ summary: "A product's published reviews" })
  product(
    @Param('productId', UUID) id: string,
    @Query() query: ReviewQueryDto,
  ): Promise<ReviewPageDto> {
    return this.reviews.listFor(ReviewTarget.PRODUCT, id, query, null);
  }

  @Public()
  @Get('sellers/:sellerId/reviews')
  @ResponseMessage('Reviews retrieved')
  @ApiEnvelopedResponse(ReviewPageDto, {
    status: HttpStatus.OK,
    description: 'Reviews',
    message: 'Reviews retrieved',
  })
  @ApiOperation({ summary: "A seller's published reviews" })
  seller(
    @Param('sellerId', UUID) id: string,
    @Query() query: ReviewQueryDto,
  ): Promise<ReviewPageDto> {
    return this.reviews.listFor(ReviewTarget.SELLER, id, query, null);
  }
}

@ApiTags('Reviews')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('vet')
  @ResponseMessage('Review posted')
  @ApiOperation({ summary: 'Review a vet after a completed booking (one per booking)' })
  @ApiEnvelopedResponse(ReviewDto, {
    status: HttpStatus.CREATED,
    description: 'Review',
    message: 'Review posted',
  })
  @ApiErrorResponse(HttpStatus.CONFLICT, 'ALREADY_REVIEWED')
  vet(@CurrentUser() user: AuthUser, @Body() dto: CreateVetReviewDto): Promise<ReviewDto> {
    return this.reviews.reviewVet(user.userId, dto);
  }

  @Post('product')
  @ResponseMessage('Review posted')
  @ApiOperation({ summary: 'Review a product from a delivered order (one per order item)' })
  @ApiEnvelopedResponse(ReviewDto, {
    status: HttpStatus.CREATED,
    description: 'Review',
    message: 'Review posted',
  })
  product(@CurrentUser() user: AuthUser, @Body() dto: CreateProductReviewDto): Promise<ReviewDto> {
    return this.reviews.reviewProduct(user.userId, dto);
  }

  @Post('seller')
  @ResponseMessage('Review posted')
  @ApiOperation({ summary: 'Review a seller for a delivered order (one per order)' })
  @ApiEnvelopedResponse(ReviewDto, {
    status: HttpStatus.CREATED,
    description: 'Review',
    message: 'Review posted',
  })
  seller(@CurrentUser() user: AuthUser, @Body() dto: CreateSellerReviewDto): Promise<ReviewDto> {
    return this.reviews.reviewSeller(user.userId, dto);
  }

  @Get('me')
  @ResponseMessage('Reviews retrieved')
  @ApiEnvelopedResponse(ReviewDto, {
    status: HttpStatus.OK,
    description: 'My reviews',
    message: 'Reviews retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Reviews you have written' })
  mine(@CurrentUser() user: AuthUser): Promise<ReviewDto[]> {
    return this.reviews.mine(user.userId);
  }

  @Patch(':reviewId')
  @ResponseMessage('Review updated')
  @ApiOperation({ summary: 'Edit your review (within 30 days)' })
  @ApiEnvelopedResponse(ReviewDto, {
    status: HttpStatus.OK,
    description: 'Review',
    message: 'Review updated',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('reviewId', UUID) id: string,
    @Body() dto: UpdateReviewDto,
  ): Promise<ReviewDto> {
    return this.reviews.update(user.userId, id, dto);
  }

  @Delete(':reviewId')
  @ResponseMessage('Review deleted')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Review deleted',
  })
  @ApiOperation({ summary: 'Delete one of your reviews' })
  async remove(@CurrentUser() user: AuthUser, @Param('reviewId', UUID) id: string): Promise<null> {
    await this.reviews.remove(user.userId, id);
    return null;
  }

  @Post(':reviewId/reply')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Reply saved')
  @ApiOperation({ summary: 'Reply as the reviewed vet or seller' })
  @ApiEnvelopedResponse(ReviewDto, {
    status: HttpStatus.OK,
    description: 'Review',
    message: 'Reply saved',
  })
  reply(
    @CurrentUser() user: AuthUser,
    @Param('reviewId', UUID) id: string,
    @Body() dto: ReplyReviewDto,
  ): Promise<ReviewDto> {
    return this.reviews.reply(user.userId, id, dto.reply);
  }

  @Post(':reviewId/report')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Report received')
  @ApiOperation({ summary: 'Report an abusive review (hidden for moderation after 3 reports)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Reported',
    message: 'Report received',
  })
  async report(
    @CurrentUser() user: AuthUser,
    @Param('reviewId', UUID) id: string,
    @Body() dto: ReportReviewDto,
  ): Promise<null> {
    await this.reviews.report(user.userId, id, dto.reason);
    return null;
  }
}

@ApiTags('Admin · Reviews')
@ApiBearerAuth()
@UseInterceptors(AuditedInterceptor)
@Controller('admin/reviews')
export class ReviewsAdminController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @RequirePermissions('reviews:moderate')
  @ResponseMessage('Reviews retrieved')
  @ApiOperation({ summary: 'Moderation queue (status=FLAGGED shows the most reported first)' })
  list(@Query() query: AdminReviewQueryDto): Promise<{ items: AdminReviewDto[]; total: number }> {
    return this.reviews.adminList(query);
  }

  @Patch(':reviewId')
  @RequirePermissions('reviews:moderate')
  @ResponseMessage('Review moderated')
  @ApiOperation({ summary: 'Publish, hide or flag a review; ratings are recomputed' })
  @ApiEnvelopedResponse(AdminReviewDto, {
    status: HttpStatus.OK,
    description: 'Review',
    message: 'Review moderated',
  })
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('reviewId', UUID) id: string,
    @Body() dto: ModerateReviewDto,
  ): Promise<AdminReviewDto> {
    return this.reviews.moderate(user.userId, id, dto);
  }
}
