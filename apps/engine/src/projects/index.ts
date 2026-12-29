import { randomUUID } from "node:crypto";
import { redactText } from "@taskville/adapters/redact";
import {
  type CreateProjectResponse,
  createProjectRequestSchema,
  type StoredEnvelope,
} from "@taskville/protocol";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { slugify } from "../config/config.ts";
import { type AppEnv, requireScope } from "../http/app.ts";
import { apiError } from "../http/errors.ts";
import { domainReducer, stripControlCharacters } from "../ingest/index.ts";
import { clientContentHash, ENGINE_SOURCE_ID, type Storage } from "../storage/index.ts";

// Project registry (FR-011, decision #110 default): the engine's `projects` table is the
// registry. `POST /v1/projects` (CLI token only) and the config file's projects at engine start
// both go through `createProject`, which writes the project row and its `project.created` event
// at sequence 1 in one transaction, like `ensureUnsortedProject`. Nothing edits the config file.

/** Same rule as config-file project IDs (config.ts). */
export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_NAME = 100;

/** Project text the engine will not write to the event log. Never carries the text itself. */
export class ProjectInputError extends Error {
  override name = "ProjectInputError";
}

/**
 * A root as it is judged and kept. On Windows a drive root is written with `\`: the secret filter
 * judges such a path name by name, and a `/` path there as one run, which reads as a token.
 */
function writtenRoot(root: string, platform: string): string {
  return platform === "win32" && /^[A-Za-z]:[\\/]/.test(root) ? root.replaceAll("/", "\\") : root;
}

/** A mark the redaction module leaves for anything but its guess at random-looking text. */
const SPECIFIC_MARK = /\[REDACTED:(?!high-entropy\])/;

/** On Windows, which kind of folder name stood in the way and what to do, never the name. */
function secretSentence(field: string, masked: string, platform: string): string {
  const sentence = `The project ${field} looks like it contains a secret`;
  if (field !== "root" || platform !== "win32") return sentence;
  return SPECIFIC_MARK.test(masked)
    ? `${sentence}: a folder name in it looks like a key or a password. Rename that folder.`
    : `${sentence}: a folder name in it is long (20 characters or more) and looks random, as a key does. Rename that folder.`;
}

/**
 * Project names and roots go into `project.created`, which the event log keeps forever, so they
 * must be well-formed Unicode, free of control characters, and contain nothing the redaction
 * module would mask (events.md "Masking"). The engine authors this event, so it refuses such
 * text instead of storing a masked name that differs from the project row.
 */
export function projectTextProblem(
  project: { name: string; roots: readonly string[] },
  platform: string = process.platform,
): string | undefined {
  for (const [field, text] of [
    ["name", project.name],
    ...project.roots.map((r) => ["root", writtenRoot(r, platform)] as const),
  ] as const) {
    if (!text.isWellFormed()) return `The project ${field} is not well-formed Unicode`;
    // The same control characters the ingest pipeline strips from producer text.
    if (stripControlCharacters(text) !== text)
      return `The project ${field} contains a control character`;
    const masked = redactText(text).text;
    if (masked !== text) return secretSentence(field, masked, platform);
  }
  return undefined;
}

export interface NewProjectInput {
  id: string;
  name: string;
  roots: readonly string[];
}

export interface CreateProjectOptions {
  now?: () => Date;
  newEventId?: () => string;
  /** Called after the commit of a new project, so open streams learn of it. */
  onCreated?: (projectId: string) => void;
  platform?: string;
}

/** Creates the project unless the ID exists. Returns whether it was created. */
export function createProject(
  storage: Storage,
  project: NewProjectInput,
  options: CreateProjectOptions = {},
): boolean {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const eventId = (options.newEventId ?? randomUUID)();
  const platform = options.platform ?? process.platform;
  const roots = project.roots.map((root) => writtenRoot(root, platform));
  const problem = projectTextProblem(project, platform);
  if (problem !== undefined) throw new ProjectInputError(problem);
  const added = storage.transaction((tx) => {
    if (tx.project(project.id)) return false;
    tx.insertProject({ id: project.id, name: project.name, createdAt: now, roots, builtin: false });
    const created: StoredEnvelope = {
      schemaVersion: 1,
      eventId,
      projectId: project.id,
      sourceId: ENGINE_SOURCE_ID,
      sourceEventId: `project.created:${project.id}`,
      occurredAt: now,
      receivedAt: now,
      ingestSequence: 1,
      type: "project.created",
      payload: { name: project.name, roots, builtin: false },
      evidenceIds: [],
      provenance: "live",
      late: false,
    };
    tx.appendEvent(created, clientContentHash(created));
    // Events, head, and projection commit together (data-model.md), so the new project never
    // sits at head 1 without a projection.
    tx.writeProjection({
      projectId: project.id,
      reducerVersion: domainReducer.version,
      head: 1,
      state: domainReducer.apply(domainReducer.initial(project.id), created),
    });
    return true;
  });
  if (added) options.onCreated?.(project.id);
  return added;
}

export interface ProjectRouteOptions extends CreateProjectOptions {
  storage: Storage;
}

/**
 * `POST /v1/projects` (contracts/http-api.md): `{ id?, name, roots }`, `id` defaulting to a slug
 * of `name`, roots absolute. 201 with head 1, 409 `project_exists` (including `unsorted`), 400
 * for anything else invalid. Registered on the app from `createApp`, so the Host, Origin, and
 * credential checks run first; the `projects` scope admits only the CLI token.
 */
export function registerProjectRoutes(app: Hono<AppEnv>, options: ProjectRouteOptions): void {
  app.post(
    "/v1/projects",
    requireScope("projects"),
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => apiError(c, 413, "payload_too_large", "Body too large"),
    }),
    async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined);
      const parsed = createProjectRequestSchema.safeParse(body);
      if (!parsed.success) {
        return apiError(c, 400, "bad_request", "Expected { id?, name, roots: absolute paths }");
      }
      const name = parsed.data.name.trim();
      if (name === "" || [...name].length > MAX_NAME) {
        return apiError(c, 400, "bad_request", `Name must be 1 to ${MAX_NAME} characters`);
      }
      const id = parsed.data.id ?? slugify(name);
      if (!PROJECT_ID.test(id)) {
        return apiError(
          c,
          400,
          "bad_request",
          "Project ID must be 1 to 63 lowercase letters, digits, or hyphens; pass --id",
        );
      }
      const platform = options.platform ?? process.platform;
      const roots = parsed.data.roots.map((root) => writtenRoot(root, platform));
      const project = { id, name, roots };
      const problem = projectTextProblem(project, platform);
      if (problem !== undefined) return apiError(c, 400, "bad_request", problem);
      if (!createProject(options.storage, project, options)) {
        return apiError(c, 409, "project_exists", "A project with this ID already exists");
      }
      const response: CreateProjectResponse = { ...project, head: 1 };
      return c.json(response, 201);
    },
  );
}
