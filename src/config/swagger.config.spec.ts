import { apiVersion } from './swagger.config';
import packageJson from '../../package.json';

describe('apiVersion', () => {
  it('shows the package.json version in Swagger, so the docs match the release', () => {
    expect(apiVersion()).toBe(packageJson.version);
  });
});
