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

  it('escapes values and drops a button whose link is not http(s)', () => {
    const email = renderEmail('adminAccessRequest', Language.EN, {
      fullName: '<script>x</script>',
      email: 'a@b.test',
      role: 'Support',
      time: 'now',
      reason: 'help',
      link: 'javascript:alert(1)',
    });

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&#60;script&#62;');
    expect(email.html).not.toContain('javascript:');
    expect(email.html).not.toContain('Review request');
  });

  it('draws a button for an http(s) link', () => {
    const email = renderEmail('adminAccessApproved', Language.EN, {
      fullName: 'Rafi',
      role: 'Support',
      nextStep: 'Sign in with your existing Pawly account.',
      link: 'https://admin.pawly.test/sign-in',
    });

    expect(email.html).toContain('href="https://admin.pawly.test/sign-in"');
    expect(email.html).toContain('Sign in to Pawly Admin');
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
