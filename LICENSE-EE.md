# Mantle Enterprise Edition License

**Version 1.0. Draft for legal review: not yet in force.**

Copyright 2026 Cross Works Engineering (Pty) Ltd (the **"Licensor"**).

This license follows the source-available enterprise model that open-core
projects use for their paid features: anyone may read, change and test the
code, and production use needs a paid subscription.

## 1. Definitions

1. **"EE Files"** means every file in a folder named `ee` or `(ee)`, at any
   depth of the Mantle source tree, in each version of Mantle. For example
   `packages/tools/src/ee/` and `server/web/app/api/(ee)/` hold EE Files.
2. **"EE Feature"** means a feature that the EE Files make, and that an edition
   switch turns on (`EDITION_SWITCHES` in `packages/config/src/edition.ts`).
   Every EE Feature is off unless a switch turns it on.
3. **"Box"** means one running installation of Mantle, with its own database.
4. **"Enterprise Subscription"** means a current, paid subscription under the
   Mantle Enterprise Subscription Agreement
   ([`ENTERPRISE-AGREEMENT.md`](./ENTERPRISE-AGREEMENT.md)), or another written
   agreement with the Licensor, whose order names the EE Feature and the Box.
5. **"Production Use"** means any use other than development and testing,
   including any use for business, for clients or with real business data.

## 2. Relation to the other Mantle licenses

The EE Files are **not** licensed under the Functional Source License in
[`LICENSE.md`](./LICENSE.md). The FSL's _Grant of Future License_ does not
apply to them: they do not become available under the MIT license on any
date. Every other file of Mantle stays under `LICENSE.md`, and this license
does not limit what `LICENSE.md` grants for those files.

Third-party components keep their own licenses
([`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md)).

## 3. What you may do with no charge

1. Read, copy and change the EE Files, and publish patches to them.
2. Run the EE Files with every EE Feature off, as part of Mantle under
   `LICENSE.md`. Mantle ships the EE Files in every copy; an EE Feature that is
   off needs no subscription.
3. Turn an EE Feature on for development and testing only.

## 4. What needs an Enterprise Subscription

To turn an EE Feature on for Production Use, you need an Enterprise
Subscription that names that EE Feature and that Box, for the time it is on.

## 5. Changes you make

You may change the EE Files. The Licensor keeps all rights in the EE Files,
and you may use a changed EE File only as this license allows for the
original: with no charge under section 3, and in Production Use only with an
Enterprise Subscription.

If you send the Licensor a change to an EE File, you give the Licensor the
right to use, change and distribute it under any license, with no charge.

## 6. What you may not do

You may not:

1. copy, distribute, sell, rent or sublicense the EE Files, an EE Feature, or
   a work made from them, apart from Mantle and except as section 3 allows;
2. remove, change or get around an edition switch, or a license notice, to
   use an EE Feature that you have no Enterprise Subscription for;
3. offer an EE Feature to others as a service.

You get no other rights than those this license gives in words.

## 7. No warranty

The EE Files are provided **"as is"**, with no warranty of any kind, express
or implied. To the extent the law allows, the Licensor is not liable for any
damage that comes from their use. An Enterprise Subscription can give other
terms for its own term and Boxes.

## 8. End

Your rights under this license end at once if you break it. They start again
if you stop the breach within 30 days of a notice from the Licensor, unless
the Licensor has sent you a notice of the same kind before. Sections 5 to 8
stay in force after this license ends.

## 9. Law

The laws of the Republic of South Africa govern this license.

Contact: **licensing@crossworks.engineering**.
