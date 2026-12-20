import { Language } from '@prisma/client';
import { renderEmail } from './email-templates';

describe('renderEmail', () => {
  it('shows the sign-in code in its own box and keeps a plain-text version', () => {
    const email = renderEmail('adminSignInCode', Language.EN, { code: '086909', minutes: 10 });

    expect(email.subject).toBe('Your Pawly Admin sign-in code');
    expect(email.text).toContain('086909');
    expect(email.text).toContain('10 minutes');
    expect(email.html).toMatch(/letter-spacing:12px;[^>]*>086909<\/div>/);
    expect(email.html).toContain('Expires in 10 minutes · works once');
    expect(email.html).toContain('Your sign-in code');
    expect(email.html).toContain('>Admin</span>');
    expect(email.html).toContain('#FBE7BC');
  });

  it('escapes values', () => {
    const email = renderEmail('adminSignInCode', Language.EN, {
      code: '<script>x</script>',
      minutes: 10,
    });

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&#60;script&#62;');
  });

  it('falls back to paragraphs for templates without a layout', () => {
    const email = renderEmail('dataExportReady', Language.EN, {});

    expect(email.html).toContain('Your data export is ready.');
    expect(email.html).toContain('src="cid:pawly-logo"');
    expect(email.html).not.toContain('>Admin</span>');
    expect(email.attachments).toEqual([
      expect.objectContaining({ cid: 'pawly-logo', contentType: 'image/png' }),
    ]);
  });
});
