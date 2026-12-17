export const NO_OWNER = "__nobody__";

export function initialOwnerChoice(
  applicationCount: number,
  currentOwnerId?: string | null,
): string {
  return applicationCount === 1 ? currentOwnerId ?? "" : "";
}

export function canSaveOwnerChoice(
  value: string,
  options: readonly { userId: string }[] | null,
): boolean {
  return options !== null && value !== "" &&
    (value === NO_OWNER || options.some(({ userId }) => userId === value));
}
