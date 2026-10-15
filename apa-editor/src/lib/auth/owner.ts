import { AsyncLocalStorage } from 'node:async_hooks';
import { isCommercialEdition } from '@/lib/edition';

/**
 * Whose data a request reads and writes. API routes run their handler inside `runAsOwner`
 * (see `apiRoute`), and the stores read `currentOwnerId()` instead of taking the owner as a
 * parameter, so agent tools deep in a chat turn are scoped without threading it through.
 *
 * The personal edition has a single owner, `LOCAL_OWNER_ID`, which is also what every row
 * written before accounts existed carries. The commercial edition fails closed: code that
 * reaches a store outside a request scope throws instead of falling back to a shared owner.
 */
export const LOCAL_OWNER_ID = 'local';

interface OwnerScope {
    id: string;
    /** A guest trying the editor without an account (commercial edition). */
    guest: boolean;
}

// Next.js may load a module once per route: the storage lives on globalThis like the db pool.
const storage: AsyncLocalStorage<OwnerScope> = ((globalThis as any).__apaOwnerScope ??= new AsyncLocalStorage<OwnerScope>());

export class MissingOwnerError extends Error {
    constructor() {
        super('Operación de datos fuera de una sesión de usuario.');
    }
}

export function runAsOwner<T>(ownerId: string, fn: () => T, options: { guest?: boolean } = {}): T {
    return storage.run({ id: ownerId, guest: options.guest === true }, fn);
}

/**
 * The owner of the running request. Stores read it once, synchronously, when they are called:
 * callbacks queued behind other writes then still use the caller's owner.
 */
export function currentOwnerId(): string {
    const owner = storage.getStore();
    if (owner) return owner.id;
    if (isCommercialEdition()) throw new MissingOwnerError();
    return LOCAL_OWNER_ID;
}

/** Whether the running request belongs to a guest (never in the personal edition). */
export function currentOwnerIsGuest(): boolean {
    return storage.getStore()?.guest === true;
}

/** Binds `fn` to the current owner, for work that runs after the request (e.g. `after()` in Next). */
export function bindToCurrentOwner<A extends unknown[], T>(fn: (...args: A) => T): (...args: A) => T {
    const owner = currentOwnerId();
    const guest = currentOwnerIsGuest();
    return (...args) => runAsOwner(owner, () => fn(...args), { guest });
}
