/**
 * Primitive obsession PR 4: the two ids a person goes by (D-089). A People row's `person_id` and a
 * sign-in's `first.last` actor id are both strings in the database, so nothing stopped one being passed
 * where the other, or a whole queue, was meant. These brands exist only at compile time; call the
 * constructors where an id comes in (a sign-in, an account or People row, a Principal), not at each use.
 */
export type PersonId = string & { readonly __brand: "PersonId" };
export type ActorId = string & { readonly __brand: "ActorId" };

export const personId = (id: string): PersonId => id as PersonId;
export const actorId = (id: string): ActorId => id as ActorId;
