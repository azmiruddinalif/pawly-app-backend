import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Roles } from '../../common/auth/roles.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { BookingsService } from './bookings.service';
import {
  BookingCheckoutDto,
  BookingDto,
  BookingQueryDto,
  CancelBookingDto,
  CreateBookingDto,
  RescheduleBookingDto,
} from './dto/booking.dto';

const UUID = new ParseUUIDPipe();

@ApiTags('Bookings')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Post()
  @ResponseMessage('Booking created')
  @ApiOperation({
    summary: 'Book a vet (chat, clinic visit, or EXTERNAL Cal.com/Calendly link)',
    description:
      'Holds the slot for a few minutes and starts the payment; open `payment.checkoutUrl`. The booking confirms when payment succeeds. 409 SLOT_UNAVAILABLE if someone else got it first.',
  })
  @ApiEnvelopedResponse(BookingCheckoutDto, {
    status: HttpStatus.CREATED,
    description: 'Booking and payment',
    message: 'Booking created',
  })
  @ApiErrorResponse(HttpStatus.CONFLICT, 'SLOT_UNAVAILABLE')
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateBookingDto,
  ): Promise<BookingCheckoutDto> {
    return this.bookings.create(user.workspaceId, user.userId, dto);
  }

  @Get()
  @ResponseMessage('Bookings retrieved')
  @ApiOperation({ summary: 'My bookings (upcoming by default, or past)' })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Bookings',
    message: 'Bookings retrieved',
    isArray: true,
  })
  list(@CurrentUser() user: AuthUser, @Query() query: BookingQueryDto): Promise<BookingDto[]> {
    return this.bookings.list(user.userId, query);
  }

  @Get(':bookingId')
  @ResponseMessage('Booking retrieved')
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Booking',
    message: 'Booking retrieved',
  })
  @ApiOperation({ summary: 'Booking details' })
  get(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
  ): Promise<BookingDto> {
    return this.bookings.get(user.userId, bookingId);
  }

  @Post(':bookingId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Booking canceled')
  @ApiOperation({
    summary:
      'Cancel (parent or vet). Full refund when the vet cancels or the parent cancels early enough.',
  })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Booking',
    message: 'Booking canceled',
  })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
    @Body() dto: CancelBookingDto,
  ): Promise<BookingDto> {
    return this.bookings.cancel(user.userId, bookingId, dto.reason);
  }

  @Post(':bookingId/reschedule')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Booking rescheduled')
  @ApiOperation({ summary: 'Move a confirmed booking to another free slot' })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Booking',
    message: 'Booking rescheduled',
  })
  reschedule(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
    @Body() dto: RescheduleBookingDto,
  ): Promise<BookingDto> {
    return this.bookings.reschedule(user.userId, bookingId, dto.startsAt, dto.chamberId);
  }
}

@ApiTags('Vets · My practice')
@ApiBearerAuth()
@Roles(UserRole.VET)
@Controller('vet-profile/bookings')
export class VetBookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @ResponseMessage('Bookings retrieved')
  @ApiOperation({ summary: 'My appointments (filter by date range or status)' })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Bookings',
    message: 'Bookings retrieved',
    isArray: true,
  })
  list(@CurrentUser() user: AuthUser, @Query() query: BookingQueryDto): Promise<BookingDto[]> {
    return this.bookings.vetList(user.userId, query);
  }

  @Post(':bookingId/no-show')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Marked as no-show')
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Booking',
    message: 'Marked as no-show',
  })
  @ApiOperation({ summary: 'Mark a booking as a no-show' })
  noShow(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
  ): Promise<BookingDto> {
    return this.bookings.markNoShow(user.userId, bookingId);
  }

  @Post(':bookingId/complete')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Booking completed')
  @ApiOperation({ summary: 'Complete a clinic visit' })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Booking',
    message: 'Booking completed',
  })
  complete(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
  ): Promise<BookingDto> {
    return this.bookings.complete(user.userId, bookingId);
  }

  @Post(':bookingId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Booking canceled')
  @ApiOperation({ summary: 'Cancel as the vet (the parent is refunded in full)' })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Booking',
    message: 'Booking canceled',
  })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
    @Body() dto: CancelBookingDto,
  ): Promise<BookingDto> {
    return this.bookings.cancel(user.userId, bookingId, dto.reason);
  }
}
