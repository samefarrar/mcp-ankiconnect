/**
 * DNS-rebinding protection for the streamable HTTP transport, as the Python
 * SDK's TransportSecurityMiddleware does it (main.configure_http feeds it).
 *
 * Why not the Node SDK's hostHeaderValidation: it matches hostnames only, so
 * an ANKI_MCP_ALLOWED_HOSTS entry "agent:8000" would admit every port, and
 * "[::1]:8000" would be cut to "[". Python matches the whole Host header:
 * exactly, or by a "host:*" pattern for any port.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

export interface TransportSecurity {
  allowedHosts: string[];
  allowedOrigins: string[];
}

/**
 * FastMCP's localhost defaults plus ANKI_MCP_ALLOWED_HOSTS, each entry
 * verbatim (comma-separated host:port patterns). FastMCP builds these at
 * construction, before configure_http changes the host, so they apply
 * whatever ANKI_MCP_HOST is.
 */
export function transportSecurity(env: NodeJS.ProcessEnv = process.env): TransportSecurity {
  const extra = (env.ANKI_MCP_ALLOWED_HOSTS ?? "").split(",").filter((h) => h);
  return {
    allowedHosts: ["127.0.0.1:*", "localhost:*", "[::1]:*", ...extra],
    allowedOrigins: ["http://127.0.0.1:*", "http://localhost:*", "http://[::1]:*"],
  };
}

/** An exact match, or a "base:*" pattern followed by any port. */
function matches(value: string, allowed: string[]): boolean {
  if (allowed.includes(value)) return true;
  return allowed.some((a) => a.endsWith(":*") && value.startsWith(`${a.slice(0, -2)}:`));
}

export function hostAllowed(host: string | undefined, allowed: string[]): boolean {
  return Boolean(host) && matches(host!, allowed);
}

/** An absent Origin is a same-origin request, and allowed. */
export function originAllowed(origin: string | undefined, allowed: string[]): boolean {
  return !origin || matches(origin, allowed);
}

/**
 * The checks of Python's `validate_request`, in its order and with its
 * status codes: a POST needs a JSON Content-Type (400), then the Host
 * header (421) and the Origin header (403).
 */
export function transportSecurityMiddleware(settings: TransportSecurity): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "POST") {
      const type = req.headers["content-type"];
      if (!type || !type.toLowerCase().startsWith("application/json")) {
        res.status(400).end("Invalid Content-Type header");
        return;
      }
    }
    if (!hostAllowed(req.headers.host, settings.allowedHosts)) {
      res.status(421).end("Invalid Host header");
      return;
    }
    if (!originAllowed(req.headers.origin, settings.allowedOrigins)) {
      res.status(403).end("Invalid Origin header");
      return;
    }
    next();
  };
}
