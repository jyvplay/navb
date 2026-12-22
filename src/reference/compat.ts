/**
 * Environment shim preserving the shared reference exports.
 * The origin repo ran on Vite (`import.meta.env`); this workspace runs on Next.js, which inlines
 * `process.env.NODE_ENV` into client bundles. Assets are served from `/public` at the site root.
 */
export const BASE_URL = '/';
export const PROD = process.env.NODE_ENV === 'production';
