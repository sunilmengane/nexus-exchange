// story: C3-01 · BR-KYC-08, BR-KYC-09 · 09 §3 (individual_profile 🔒, person_identity) · ADR-016 ·
// rules 4, 11, 13 · The individual customer's KYC details, owned by the customers module and used by
// the kyc module's wizard and decision through this file only. Names, date of birth and addresses
// are stored encrypted with the tenant's key (field names as the rest of the module: first_name,
// last_name, dob, address), with the tenant's search hash of the full name; nothing is logged.
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { decryptField, encryptField, searchHash, type TenantKeys } from '../../security';

export interface PostalAddress {
  readonly line1: string;
  readonly line2?: string | undefined;
  readonly city: string;
  readonly postcode: string;
  /** ISO 3166-1 alpha-2. */
  readonly country: string;
}

export interface PersonalDetails {
  readonly firstName: string;
  readonly middleName: string | null;
  readonly lastName: string;
  /** YYYY-MM-DD. */
  readonly dob: string;
  readonly nationality: string[];
  /** Option keys of the M05 lists (i18n), never free text. */
  readonly occupation: string;
  readonly employmentStatus: string;
}

export interface AddressDetails {
  readonly address: PostalAddress;
  /** YYYY-MM-DD: moved in. */
  readonly addressSince: string;
  readonly previousAddress: PostalAddress | null;
}

export interface PurposeDetails {
  readonly purpose: string;
  readonly expectedMonthlyBand: string;
  readonly sourceOfFunds: string;
}

export interface KycProfile {
  readonly personal: PersonalDetails | null;
  readonly address: AddressDetails | null;
  readonly purpose: PurposeDetails | null;
}

interface ProfileRow {
  first_name: string;
  middle_name: string | null;
  last_name: string;
  dob: string | null;
  nationality: string[] | null;
  occupation: string | null;
  employment_status: string | null;
  address: string | null;
  address_since: string | null;
  previous_address: string | null;
  purpose: string | null;
  expected_monthly_band: string | null;
  source_of_funds: string | null;
}

/** The customer's KYC details, decrypted; each part null until its step is saved. */
export async function kycProfile(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  customerId: string,
): Promise<KycProfile> {
  const { rows } = await sql<ProfileRow>`
    select first_name, middle_name, last_name, dob, nationality, occupation, employment_status,
           address, address_since::text as address_since, previous_address, purpose,
           expected_monthly_band, source_of_funds
    from customer.individual_profile where customer_id = ${customerId}::uuid`.execute(trx);
  const r = rows[0];
  if (!r) return { personal: null, address: null, purpose: null };
  const dec = (field: string, v: string | null) => (v ? decryptField(keys, field, v) : null);
  const dob = dec('dob', r.dob);
  const personal: PersonalDetails | null =
    dob && r.occupation && r.employment_status
      ? {
          firstName: decryptField(keys, 'first_name', r.first_name),
          middleName: dec('middle_name', r.middle_name),
          lastName: decryptField(keys, 'last_name', r.last_name),
          dob,
          nationality: r.nationality ?? [],
          occupation: r.occupation,
          employmentStatus: r.employment_status,
        }
      : null;
  const address = dec('address', r.address);
  const previous = dec('previous_address', r.previous_address);
  return {
    personal,
    address:
      address && r.address_since
        ? {
            address: JSON.parse(address) as PostalAddress,
            addressSince: r.address_since,
            previousAddress: previous ? (JSON.parse(previous) as PostalAddress) : null,
          }
        : null,
    purpose:
      r.purpose && r.expected_monthly_band && r.source_of_funds
        ? {
            purpose: r.purpose,
            expectedMonthlyBand: r.expected_monthly_band,
            sourceOfFunds: r.source_of_funds,
          }
        : null,
  };
}

/** Step 1 (personal details): creates the profile or replaces these fields. */
export async function savePersonalDetails(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  customerId: string,
  p: PersonalDetails,
): Promise<void> {
  const enc = (field: string, v: string) => encryptField(keys, field, v);
  const middle = p.middleName ? enc('middle_name', p.middleName) : null;
  const nameHash = searchHash(keys, 'full_name', `${p.firstName} ${p.lastName}`);
  await sql`
    insert into customer.individual_profile (customer_id, tenant_id, first_name, middle_name, last_name,
      name_search_hash, dob, nationality, occupation, employment_status)
    values (${customerId}::uuid, ${ctx.tenantId}::uuid, ${enc('first_name', p.firstName)}, ${middle},
            ${enc('last_name', p.lastName)}, ${nameHash}, ${enc('dob', p.dob)},
            ${p.nationality}::char(2)[], ${p.occupation}, ${p.employmentStatus})
    on conflict (customer_id) do update set
      first_name = excluded.first_name, middle_name = excluded.middle_name,
      last_name = excluded.last_name, name_search_hash = excluded.name_search_hash,
      dob = excluded.dob, nationality = excluded.nationality, occupation = excluded.occupation,
      employment_status = excluded.employment_status`.execute(trx);
}

async function updateProfile(
  trx: Transaction<unknown>,
  customerId: string,
  set: ReturnType<typeof sql>,
): Promise<void> {
  const { rows } = await sql<{ customer_id: string }>`
    update customer.individual_profile set ${set}
    where customer_id = ${customerId}::uuid returning customer_id`.execute(trx);
  // The personal details come first (they create the profile).
  if (rows.length === 0) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'step', code: 'PERSONAL_FIRST' }] });
  }
}

/** Step 2 (address): the residence country is the current address's (BR-KYC-08). */
export async function saveAddressDetails(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  customerId: string,
  a: AddressDetails,
): Promise<void> {
  const address = encryptField(keys, 'address', JSON.stringify(a.address));
  const previous = a.previousAddress
    ? encryptField(keys, 'previous_address', JSON.stringify(a.previousAddress))
    : null;
  await updateProfile(
    trx,
    customerId,
    sql`address = ${address}, address_since = ${a.addressSince}::date, previous_address = ${previous}`,
  );
  await sql`update customer.customer set residence_country = ${a.address.country}
            where id = ${customerId}::uuid`.execute(trx);
}

/** Step 3 (purpose of the account). */
export async function savePurposeDetails(
  trx: Transaction<unknown>,
  customerId: string,
  p: PurposeDetails,
): Promise<void> {
  await updateProfile(
    trx,
    customerId,
    sql`purpose = ${p.purpose}, expected_monthly_band = ${p.expectedMonthlyBand},
        source_of_funds = ${p.sourceOfFunds}`,
  );
}

export interface CustomerKycFacts {
  readonly status: string;
  readonly type: 'INDIVIDUAL' | 'BUSINESS';
  readonly kycTier: 'T0' | 'T1' | 'T2' | 'T3' | 'BUSINESS' | null;
  readonly riskBand: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  readonly residenceCountry: string | null;
  readonly personIdentityId: string | null;
}

export async function customerKycFacts(
  trx: Transaction<unknown>,
  customerId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<CustomerKycFacts | null> {
  const { rows } = await sql<{
    status: string;
    type: CustomerKycFacts['type'];
    kyc_tier: CustomerKycFacts['kycTier'];
    risk_band: CustomerKycFacts['riskBand'];
    residence_country: string | null;
    person_identity_id: string | null;
  }>`
    select status, type, kyc_tier, risk_band, residence_country, person_identity_id
    from customer.customer where id = ${customerId}::uuid
    ${opts.forUpdate ? sql`for update` : sql``}`.execute(trx);
  const r = rows[0];
  return r
    ? {
        status: r.status,
        type: r.type,
        kycTier: r.kyc_tier,
        riskBand: r.risk_band,
        residenceCountry: r.residence_country,
        personIdentityId: r.person_identity_id,
      }
    : null;
}

/** P9-04: sets the customer's tier (the caller records the kyc.tier_change in the same transaction). */
export async function setKycTier(
  trx: Transaction<unknown>,
  customerId: string,
  from: string | null,
  to: 'T0' | 'T1' | 'T2' | 'T3',
): Promise<void> {
  const { rows } = await sql<{ id: string }>`
    update customer.customer set kyc_tier = ${to}
    where id = ${customerId}::uuid and kyc_tier is not distinct from ${from}
    returning id`.execute(trx);
  if (rows.length === 0) throw new AppError('CONFLICT_VERSION');
}

export type DuplicateReferral =
  | 'DUPLICATE_OF_BLOCKED'
  | 'DUPLICATE_OF_EXITED'
  | 'POSSIBLE_DUPLICATE_OF_EXITED';

/**
 * BR-KYC-09 (minimal, OQ-107): links the customer to the one person_identity of their hashes,
 * across tenants, creating it the first time. A match on the document number wins. Name + DOB
 * links only where it cannot be two people: when either side has no document number (which is
 * then recorded on the person, once); two different document numbers are two people, however alike
 * their names and birthdays. The MLRO decides when that person is BLOCKED or any customer of theirs
 * was exited or frozen; and also, without a link, when someone with the same name and DOB but
 * another document is (POSSIBLE_DUPLICATE_OF_EXITED, BR-KYC-09, OQ-107). Runs on the app_platform
 * pool (person_identity is platform scope).
 */
export async function linkPersonIdentity(
  trx: Transaction<unknown>,
  customerId: string,
  hashes: { nameDob: string; docNumber: string | null },
): Promise<{ personIdentityId: string; referral: DuplicateReferral | null }> {
  // One person at a time, on every key they can be found by (taken in one order, so two linkings
  // never wait on each other crosswise): two customers of the same person find each other.
  const keys = [`person_identity:name:${hashes.nameDob}`];
  if (hashes.docNumber) keys.push(`person_identity:doc:${hashes.docNumber}`);
  for (const key of keys.sort()) {
    await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(trx);
  }
  const byDoc = hashes.docNumber
    ? await sql<{ id: string; status: string }>`
        select id, status from customer.person_identity
        where doc_number_hash = ${hashes.docNumber}`.execute(trx)
    : { rows: [] };
  let identity = byDoc.rows[0];
  if (!identity) {
    const byName = await sql<{ id: string; status: string; doc_number_hash: string | null }>`
      select id, status, doc_number_hash from customer.person_identity
      where name_dob_hash = ${hashes.nameDob}
        and (${hashes.docNumber}::text is null or doc_number_hash is null)
      order by created_at, id
      limit 1`.execute(trx);
    const match = byName.rows[0];
    if (match && hashes.docNumber && match.doc_number_hash === null) {
      // The person was known by name and DOB only: their document number is recorded now.
      await sql`update customer.person_identity set doc_number_hash = ${hashes.docNumber}
                where id = ${match.id}::uuid and doc_number_hash is null`.execute(trx);
    }
    identity = match;
  }
  if (!identity) {
    const created = await sql<{ id: string; status: string }>`
      insert into customer.person_identity (doc_number_hash, name_dob_hash)
      values (${hashes.docNumber}, ${hashes.nameDob}) returning id, status`.execute(trx);
    identity = created.rows[0];
  }
  if (!identity) throw new AppError('INTERNAL_ERROR');
  await sql`update customer.customer set person_identity_id = ${identity.id}::uuid
            where id = ${customerId}::uuid and person_identity_id is distinct from ${identity.id}::uuid`.execute(
    trx,
  );
  if (identity.status === 'BLOCKED') {
    return { personIdentityId: identity.id, referral: 'DUPLICATE_OF_BLOCKED' };
  }
  const others = await sql<{ status: string }>`
    select status from customer.customer
    where person_identity_id = ${identity.id}::uuid and id <> ${customerId}::uuid
      and status in ('CLOSED_BY_COMPLIANCE', 'FROZEN')
    limit 1`.execute(trx);
  if (others.rows[0]) return { personIdentityId: identity.id, referral: 'DUPLICATE_OF_EXITED' };
  // Not linked (another document), but the same name and DOB as a blocked or exited person: the
  // MLRO looks (BR-KYC-09). The lock above on the name key covers these rows too.
  const near = await sql<{ id: string }>`
    select p.id from customer.person_identity p
    where p.name_dob_hash = ${hashes.nameDob} and p.id <> ${identity.id}::uuid
      and (p.status = 'BLOCKED' or exists (
        select from customer.customer c
        where c.person_identity_id = p.id and c.status in ('CLOSED_BY_COMPLIANCE', 'FROZEN')))
    limit 1`.execute(trx);
  return {
    personIdentityId: identity.id,
    referral: near.rows[0] ? 'POSSIBLE_DUPLICATE_OF_EXITED' : null,
  };
}
