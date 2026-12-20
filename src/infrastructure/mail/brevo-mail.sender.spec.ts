import { type AppConfigService } from '../../config/environment';
import { BrevoMailSender, parseMailAddress } from './brevo-mail.sender';

function configWith(values: Record<string, string | undefined>): AppConfigService {
  return { get: (key: string) => values[key] } as unknown as AppConfigService;
}

describe('parseMailAddress', () => {
  it('splits a display name and address', () => {
    expect(parseMailAddress('Pawly <info@example.com>')).toEqual({
      email: 'info@example.com',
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

describe('BrevoMailSender', () => {
  const config = configWith({
    MAIL_FROM: 'Pawly <info@example.com>',
    BREVO_API_KEY: 'test-key',
    BREVO_API_URL: 'https://api.brevo.com/v3/smtp/email',
  });
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => fetchMock.mockRestore());

  it('posts the message to the Brevo API', async () => {
    fetchMock.mockResolvedValue(new Response('{"messageId":"<1@brevo>"}', { status: 201 }));

    await new BrevoMailSender(config).send({
      to: 'staff@example.com',
      subject: 'Hello',
      text: 'Plain',
      html: '<p>Plain</p>',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['api-key']).toBe('test-key');
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { email: 'info@example.com', name: 'Pawly' },
      to: [{ email: 'staff@example.com' }],
      subject: 'Hello',
      textContent: 'Plain',
      htmlContent: '<p>Plain</p>',
      tags: ['pawly'],
    });
  });

  it('leaves out htmlContent when there is no HTML part', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 201 }));

    await new BrevoMailSender(config).send({ to: 'a@b.co', subject: 's', text: 't' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty('htmlContent');
  });

  it('throws with the status when Brevo refuses, without the key', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"code":"unauthorized","message":"Key not found"}', { status: 401 }),
    );

    let error: Error | undefined;
    try {
      await new BrevoMailSender(config).send({ to: 'a@b.co', subject: 's', text: 't' });
    } catch (caught) {
      error = caught as Error;
    }
    expect(error?.message).toContain('HTTP 401');
    expect(error?.message).toContain('Key not found');
    expect(error?.message).not.toContain('test-key');
  });
});
