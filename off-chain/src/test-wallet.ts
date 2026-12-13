import { constants, closeSync, fstatSync, openSync, readFileSync } from "node:fs";

export function testWalletWords(path = process.env.K0NGO_TEST_WALLET) {
  if (!path) throw new Error("Submission needs K0NGO_TEST_WALLET");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > 2048) {
      throw new Error("Expected an owner-only dedicated test wallet file");
    }
    const data = JSON.parse(readFileSync(fd, "utf8"));
    if (data.purpose !== "k0ngo-test-only" || !Array.isArray(data.words) ||
        ![15, 24].includes(data.words.length) || !data.words.every((w: unknown) => typeof w === "string" && /^[a-z]+$/.test(w))) {
      throw new Error("Expected dedicated test wallet");
    }
    return data.words as string[];
  } finally { closeSync(fd); }
}
