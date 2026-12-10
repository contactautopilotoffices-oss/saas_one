// Decides whether an employee profile edit may be copied onto its linked app account.
// A profile can end up linked to someone else's account (for example after a bulk import
// renamed rows by E-code). Copying the new name onto that account renames a different person,
// so the copy only happens when the account's current name looks like the same employee.

const nameTokens = (name: string | null | undefined) =>
    String(name || '')
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter(token => token.length >= 3);

// Same token, or the same first four letters (covers Siddalingappa / Siddhalingappa, Shriharii / Shrihari).
const tokensMatch = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4));

export function isSamePersonName(accountName: string | null | undefined, ...profileNames: Array<string | null | undefined>): boolean {
    const accountTokens = nameTokens(accountName);
    // An account with no usable name has nothing to protect.
    if (accountTokens.length === 0) return true;
    return profileNames.some(profileName =>
        nameTokens(profileName).some(profileToken => accountTokens.some(accountToken => tokensMatch(accountToken, profileToken)))
    );
}
