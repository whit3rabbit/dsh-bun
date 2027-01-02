/** POSIX `flock(2)` through `bun:ffi`, for a standalone executable that runs without its native modules beside it. */

import { constants } from 'node:os'
import { getSystemErrorName } from 'node:util'

const LOCK_EX = 2
const LOCK_NB = 4

/**
 * Attempt an exclusive, nonblocking `flock` on the caller's descriptor, with the results of the native entry it replaces.
 * @param fd - Open file descriptor to lock; closing it releases the lock.
 * @returns A promise resolving on acquisition. Contention rejects with EAGAIN; other failures reject with their code.
 */
export async function tryLockExclusiveBun(fd: number): Promise<void> {
  const { dlopen, FFIType, read } = await import('bun:ffi')
  const signature = {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  } as const
  const pointer = { args: [], returns: FFIType.ptr } as const
  const libc = process.platform === 'darwin'
    ? dlopen('/usr/lib/libSystem.B.dylib', { ...signature, __error: pointer })
    : dlopen('libc.so.6', { ...signature, __errno_location: pointer })
  const location = '__error' in libc.symbols ? libc.symbols.__error : libc.symbols.__errno_location
  if (libc.symbols.flock(fd, LOCK_EX | LOCK_NB) === 0) return
  const address = location()
  // The lock was not granted, so an unreadable errno must still reject.
  const errno = (address === null ? 0 : read.i32(address, 0)) || constants.errno.EIO
  const code = getSystemErrorName(-errno)
  throw Object.assign(new Error(`${code}: flock failed`), { code, errno, syscall: 'flock' })
}
