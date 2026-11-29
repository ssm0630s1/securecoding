import "express-session";

declare module "express-session" {
  interface SessionData {
    csrfToken?: string;
    user?: {
      id: number;
      email: string;
      name: string;
      role: string;
    };
  }
}
