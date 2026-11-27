// story: P19-02 · 08 §3 · Entry point for Vercel Node functions (region lhr1; vercel.json and the
// deployment come with the deploy story). Vercel serves the default-exported Hono app.
import { createApp } from './app';

const app = createApp();

export default app;
