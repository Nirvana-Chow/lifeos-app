import {cache} from 'react';
import {headers} from 'next/headers';
import {readPlatformPagePrincipal} from './runtime';

// Share the server render's identity read between the personal layout and page.
export const readPersonalPagePrincipal = cache(async () =>
  readPlatformPagePrincipal(await headers(), {distinguishUnavailable: true}),
);
