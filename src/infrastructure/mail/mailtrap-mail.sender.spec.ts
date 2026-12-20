import { type AppConfigService } from '../../config/environment';
import { MailtrapMailSender, parseMailAddress } from './mailtrap-mail.sender';

function configWith(values: Record<string, string | undefined>): AppConfigService {
  return { get: (key: string) => values[key] } as unknown as AppConfigService;
}

describe('parseMailAddress', () => {
  it('splits a display name and address', () => {
    expect(parseMailAddress('Pawly <hello@demomailtrap.co>')).toEqual({
      email: 'hello@demomailtrap.co',
      name: 'Pawly',
    });
    expect(parseMailAddress('"Pawly Team" <team@pawly.app>')).toEqual({
      email: 'team@pawly.app',
      name: 'Pawly Team',
    });
  });

  it('accepts a bare address', () => {
    expect(parseMailAddress(' no-reply@pawly.app ')).toEqual({ email: 'no-reply@pawly.app' });
    expect(parseMailAddress('<no-reply@pawly.app>')).toEqual({ email: 'no-reply@pawly.app' });
  });
});

describe('MailtrapMailSender', () => {
  const config = configWith({
    MAIL_FROM: 'Pawly <hello@demomailtrap.co>',
    MAILTRAP_API_TOKEN: 'test-token',
    MAILTRAP_API_URL: 'https://send.api.mailtrap.io/api/send',
  });
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => fetchMock.mockRestore());

  it('posts the message to the Mailtrap API', async () => {
    fetchMock.mockResolvedValue(new Response('{"success":true}', { status: 200 }));

    await new MailtrapMailSender(config).send({
      to: 'staff@example.com',
      subject: 'Hello',
      text: 'Plain',
      html: '<p>Plain</p>',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://send.api.mailtrap.io/api/send');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body as string)).toEqual({
      from: { email: 'hello@demomailtrap.co', name: 'Pawly' },
      to: [{ email: 'staff@example.com' }],
      subject: 'Hello',
      text: 'Plain',
      html: '<p>Plain</p>',
      category: 'Pawly',
    });
  });

  it('throws with the status when Mailtrap refuses, without the token', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"success":false,"errors":["Unauthorized"]}', { status: 401 }),
    );

    let error: Error | undefined;
    try {
      await new MailtrapMailSender(config).send({ to: 'a@b.co', subject: 's', text: 't' });
    } catch (caught) {
      error = caught as Error;
    }
    expect(error?.message).toContain('HTTP 401');
    expect(error?.message).toContain('Unauthorized');
    expect(error?.message).not.toContain('test-token');
  });
});
