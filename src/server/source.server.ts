// The two state files `pi-quota-bar` writes, read only: fixed names in one folder, and only what the owner alone can
// change. How such a file is read is shared with the adapter that reads Claude's credentials.

import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { type FileRead, fieldOf, isMissing, parseJson } from "../domain/quota.ts";

/** Both files as read now. */
export type StateFiles = { readonly claudeState: FileRead; readonly snapshot: FileRead };

const CLAUDE_STATE_BYTES = 64 * 1024;
const SNAPSHOT_BYTES = 256 * 1024;

/** Reads both state files in `directory`; never throws. */
export async function readStateFiles(directory: string): Promise<StateFiles> {
	const refused = await refusedFolder(directory);
	if (refused !== undefined) return { claudeState: refused, snapshot: refused };
	const [claudeState, snapshot] = await Promise.all([
		readState(join(directory, "claude-code.json"), CLAUDE_STATE_BYTES),
		readState(join(directory, "snapshot.json"), SNAPSHOT_BYTES),
	]);
	return { claudeState, snapshot };
}

const UNSAFE: FileRead = { kind: "failed", reason: "unsafe-permissions" };
const INVALID: FileRead = { kind: "failed", reason: "invalid-file" };

/** Why nothing in `directory` is read: it is missing, a link, or not its owner's alone. */
async function refusedFolder(directory: string): Promise<FileRead | undefined> {
	try {
		const stats = await lstat(directory);
		return stats.isDirectory() && isPrivate(stats) ? undefined : UNSAFE;
	} catch (error) {
		return isMissing(error) ? { kind: "missing" } : UNSAFE;
	}
}

/**
 * Whether it is the user's this server runs as and gives others none of `denied`, by default any access (POSIX; Windows
 * has no such modes).
 */
export function isPrivate({ uid, mode }: Stats, denied = 0o077): boolean {
	return process.getuid === undefined || (uid === process.getuid() && (mode & denied) === 0);
}

/** Opened without following a link, and without waiting for a pipe's writer. */
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Reads a state file: one of the version this knows. */
async function readState(path: string, maxBytes: number): Promise<FileRead> {
	const read = await readPrivateFile(path, maxBytes);
	return read.kind === "found" && fieldOf(read.data, "v") !== 1 ? INVALID : read;
}

/** Reads the JSON object in a plain file that is its owner's alone and at most `maxBytes` long; never throws. */
export async function readPrivateFile(path: string, maxBytes: number): Promise<FileRead> {
	let file: FileHandle;
	try {
		file = await open(path, OPEN_FLAGS);
	} catch (error) {
		return isMissing(error) ? { kind: "missing" } : UNSAFE;
	}
	try {
		const stats = await file.stat();
		if (!stats.isFile() || !isPrivate(stats)) return UNSAFE;
		const text = stats.size > maxBytes ? undefined : await textWithin(file, maxBytes);
		return text === undefined ? { kind: "failed", reason: "too-large" } : objectIn(text);
	} catch {
		// It could be opened and not read: its content is never reported.
		return INVALID;
	} finally {
		await file.close();
	}
}

/** The JSON object `text` is. */
function objectIn(text: string): FileRead {
	const data = parseJson(text);
	return typeof data === "object" && data !== null && !Array.isArray(data) ? { kind: "found", data } : INVALID;
}

/** The file's text; undefined once it is longer than `maxBytes`, also when it grew after its size was checked. */
async function textWithin(file: FileHandle, maxBytes: number): Promise<string | undefined> {
	const buffer = Buffer.alloc(maxBytes + 1);
	let length = 0;
	while (length <= maxBytes) {
		const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
		if (bytesRead === 0) return buffer.toString("utf8", 0, length);
		length += bytesRead;
	}
	return undefined;
}
