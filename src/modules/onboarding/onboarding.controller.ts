import { Controller, Get, HttpStatus, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse } from '../../common/swagger/api-responses';
import { type AppConfigService } from '../../config/environment';
import { OnboardingDto } from './onboarding.dto';

@ApiTags('Onboarding')
@Controller('onboarding')
export class OnboardingController {
  constructor(@Inject(ConfigService) private readonly config: AppConfigService) {}

  @Public()
  @Get()
  @ResponseMessage('Onboarding content retrieved')
  @ApiOperation({
    summary: 'Onboarding screen content',
    description:
      'The single intro screen plus the detailed "Learn more" sections. Served by the API so copy can change without an app release.',
  })
  @ApiEnvelopedResponse(OnboardingDto, {
    status: HttpStatus.OK,
    description: 'Content',
    message: 'Onboarding content retrieved',
  })
  get(): OnboardingDto {
    const trialDays = this.config.get('TRIAL_DAYS', { infer: true });
    return {
      trialDays,
      intro: {
        id: 'intro',
        emoji: '🐾',
        title: 'Everything your pet needs, in one place',
        body: `Track routines, health records and daily care for all your pets. Try every feature free for ${trialDays} days.`,
      },
      learnMore: [
        {
          id: 'pets',
          emoji: '🐶',
          title: 'Profiles for every pet',
          body: 'Add each pet with breed, age, weight and a photo. Dogs, cats, birds, fish and more.',
        },
        {
          id: 'health',
          emoji: '💉',
          title: 'Health records',
          body: 'Keep vaccines, injuries, diseases and allergies together, and get reminded before a vaccine is due.',
        },
        {
          id: 'routines',
          emoji: '🗓️',
          title: 'Routines and reminders',
          body: 'Schedule feeding, walks, medication and grooming. Pawly reminds you on time and flags anything missed.',
        },
        {
          id: 'log',
          emoji: '✅',
          title: 'Daily log',
          body: 'See each day at a glance: what was done, skipped or missed, for any date.',
        },
      ],
    };
  }
}
