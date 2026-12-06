import { Reflector } from '@nestjs/core';

/** Marks a route (or controller) as reachable without an access token. */
export const Public = Reflector.createDecorator<boolean>({ transform: () => true });
