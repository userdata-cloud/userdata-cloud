export const PASSWORD_MIN = 10;

export const ADDRESS_HELP =
  "A userdata address looks like name@mail.userdata.cloud. It is the sign-in name.";

export const PASSWORD_HELP = "Use a password of at least 10 characters.";

const ADDRESS = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?@mail\.userdata\.cloud$/;

export function normalizeAddress(input) {
  return String(input ?? "").trim().toLowerCase();
}

export function validAddress(input) {
  return ADDRESS.test(normalizeAddress(input));
}
