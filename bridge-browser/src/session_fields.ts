/** Normalizers for the optional workspace mount fields on stored browser sessions. */

export function normalizeWorkspaceIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      return undefined;
    }
    ids.push(item);
  }
  return ids;
}

export function normalizeWorkspaceName(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function normalizeAgentPreset(value: unknown): string | undefined {
  if (typeof value !== "string") {return undefined;}
  return value.trim() === "" ? undefined : value;
}
