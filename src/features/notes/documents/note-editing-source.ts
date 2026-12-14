import YAML from "yaml";
import { joinFrontmatter, readNoteSource } from "@/features/notes/documents/frontmatter";
import { getVaultBasename } from "@/features/notes/vault/vault-path";

const FRONTMATTER_BOUNDARY = "---";
const TITLE_HEADING_PATTERN = /^#\s+(.+?)\s*$/;

export const NEW_NOTE_BODY_PLACEHOLDER = "输入你想说的";

export type EditableNoteTitleStorage = "frontmatter" | "heading" | "virtual";

export type EditableNoteSource = {
  bodyLineStart: number;
  bodySource: string;
  frontmatter: Record<string, unknown>;
  hasSpacerAfterTitleHeading: boolean;
  retained?: {
    prefix: string;
    fields: Record<string, unknown>;
    heading: string;
    invalid: boolean;
  };
  path: string;
  title: string;
  titleStorage: EditableNoteTitleStorage;
};

function extractLeadingTitleHeading(bodySource: string) {
  const newlineIndex = bodySource.indexOf("\n");
  const firstLine =
    newlineIndex === -1 ? bodySource : bodySource.slice(0, newlineIndex);
  const headingMatch = firstLine.match(TITLE_HEADING_PATTERN);

  if (!headingMatch) {
    return null;
  }

  let remainder = newlineIndex === -1 ? "" : bodySource.slice(newlineIndex + 1);
  let hasSpacerAfterTitleHeading = false;

  if (/^\r?\n/.test(remainder)) {
    hasSpacerAfterTitleHeading = true;
    remainder = remainder.replace(/^\r?\n/, "");
  }

  return {
    bodyLineStart: 1 + (hasSpacerAfterTitleHeading ? 1 : 0),
    bodySource: remainder,
    hasSpacerAfterTitleHeading,
    title: headingMatch[1].trim(),
  };
}

function serializeFrontmatter(frontmatter: Record<string, unknown>) {
  const entries = Object.entries(frontmatter).filter(
    ([, value]) => value !== undefined,
  );

  if (entries.length === 0) {
    return null;
  }

  const yamlSource = YAML.stringify(Object.fromEntries(entries)).trimEnd();

  return `${FRONTMATTER_BOUNDARY}\n${yamlSource}\n${FRONTMATTER_BOUNDARY}`;
}

function composeRawNoteSource(
  frontmatter: Record<string, unknown>,
  bodySource: string,
) {
  const frontmatterBlock = serializeFrontmatter(frontmatter);

  if (!frontmatterBlock) {
    return bodySource;
  }

  if (!bodySource) {
    return `${frontmatterBlock}\n`;
  }

  return `${frontmatterBlock}\n${bodySource}`;
}

function buildBodyWithTitleHeading(
  title: string,
  bodySource: string,
  hasSpacerAfterTitleHeading: boolean,
) {
  if (!bodySource) {
    return `# ${title}`;
  }

  return `# ${title}${hasSpacerAfterTitleHeading ? "\n\n" : "\n"}${bodySource}`;
}

// The visible editor buffer has already had its metadata removed. A second
// pair of horizontal rules (or freshly pasted YAML) is part of the body.
export function parseVisibleNoteBody(bodySource: string, path: string) {
  const heading = extractLeadingTitleHeading(bodySource);
  return {
    bodySource: heading?.bodySource ?? bodySource,
    title: heading?.title || getVaultBasename(path),
  };
}

export function parseEditableNoteSource(
  rawSource: string,
  path: string,
): EditableNoteSource {
  const { bodySource, frontmatter, prefix, invalidFrontmatter } = readNoteSource(rawSource);
  const yamlTitle = typeof frontmatter.title === "string" ? frontmatter.title.trim() : "";
  const heading = extractLeadingTitleHeading(bodySource);
  const detached = !yamlTitle || heading?.title === yamlTitle ? heading : null;
  return {
    bodyLineStart: detached?.bodyLineStart ?? 0,
    bodySource: detached?.bodySource ?? bodySource,
    frontmatter,
    hasSpacerAfterTitleHeading: detached?.hasSpacerAfterTitleHeading ?? !yamlTitle,
    path,
    retained: prefix ? {
      prefix,
      fields: frontmatter,
      heading: detached ? bodySource.slice(0, bodySource.length - detached.bodySource.length) : "",
      invalid: invalidFrontmatter,
    } : undefined,
    title: yamlTitle || heading?.title || getVaultBasename(path),
    titleStorage: yamlTitle ? "frontmatter" : heading ? "heading" : "virtual",
  };
}

export function composeEditableNoteSource(
  source: EditableNoteSource,
  nextState: {
    bodySource: string;
    title: string;
  },
) {
  const nextTitle = nextState.title.trim() || getVaultBasename(source.path);

  const retained = source.retained;
  if (retained?.invalid && (retained.fields !== source.frontmatter || Object.keys(source.frontmatter).length)) {
    throw new Error("笔记元数据格式有误，未修改元数据。");
  }
  if (retained && retained.fields === source.frontmatter) {
    if (source.title === nextTitle) {
      const body = joinFrontmatter(retained.heading, nextState.bodySource);
      return joinFrontmatter(retained.prefix, body);
    }
    if (source.titleStorage !== "frontmatter") {
      return joinFrontmatter(retained.prefix, buildBodyWithTitleHeading(
        nextTitle, nextState.bodySource, source.hasSpacerAfterTitleHeading,
      ));
    }
  }
  if (source.titleStorage === "frontmatter") {
    return composeRawNoteSource(
      {
        ...source.frontmatter,
        title: nextTitle,
      },
      nextState.bodySource,
    );
  }

  if (source.titleStorage === "heading") {
    return composeRawNoteSource(
      source.frontmatter,
      buildBodyWithTitleHeading(
        nextTitle,
        nextState.bodySource,
        source.hasSpacerAfterTitleHeading,
      ),
    );
  }

  if (nextTitle !== source.title) {
    return composeRawNoteSource(
      source.frontmatter,
      buildBodyWithTitleHeading(nextTitle, nextState.bodySource, true),
    );
  }

  return composeRawNoteSource(source.frontmatter, nextState.bodySource);
}
