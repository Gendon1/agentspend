#![no_std]
//! AgentSpend Vault — spending guardrails for AI agents on Stellar.
//!
//! An owner funds the vault with a budget token (native XLM SAC on testnet,
//! any SEP-41 token in general). An AI agent can pay merchants through the
//! vault, but every payment is checked on-chain against:
//!   * a merchant allowlist,
//!   * a per-transaction cap,
//!   * a daily cap (UTC day, resets automatically).
//! Payments that violate any rule revert — the agent physically cannot
//! overspend, even if its keys or prompts are compromised.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    MerchantNotAllowed = 4,
    PerTxCapExceeded = 5,
    DailyCapExceeded = 6,
    InsufficientBalance = 7,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Agent,
    Token,
    PerTxCap,
    DailyCap,
    Allowed(Address),
    /// (utc_day, spent_that_day)
    DaySpend,
}

const DAY_SECS: u64 = 86_400;

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    /// One-time setup. `owner` funds and configures; `agent` is the only
    /// address allowed to call `pay`.
    pub fn init(
        env: Env,
        owner: Address,
        agent: Address,
        token: Address,
        per_tx_cap: i128,
        daily_cap: i128,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Owner) {
            return Err(Error::AlreadyInitialized);
        }
        if per_tx_cap <= 0 || daily_cap < per_tx_cap {
            return Err(Error::InvalidAmount);
        }
        let s = env.storage().instance();
        s.set(&DataKey::Owner, &owner);
        s.set(&DataKey::Agent, &agent);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::PerTxCap, &per_tx_cap);
        s.set(&DataKey::DailyCap, &daily_cap);
        s.set(&DataKey::DaySpend, &(0u64, 0i128));
        Ok(())
    }

    /// Owner tops up the agent budget.
    pub fn deposit(env: Env, amount: i128) -> Result<(), Error> {
        let owner = Self::owner(&env)?;
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        Self::token_client(&env).transfer(
            &owner,
            &env.current_contract_address(),
            &amount,
        );
        Ok(())
    }

    /// Owner adds/removes a merchant from the allowlist.
    pub fn set_allowed(env: Env, merchant: Address, allowed: bool) -> Result<(), Error> {
        Self::owner(&env)?.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::Allowed(merchant), &allowed);
        Ok(())
    }

    /// Owner adjusts caps (e.g. tighten after suspicious behaviour).
    pub fn set_caps(env: Env, per_tx_cap: i128, daily_cap: i128) -> Result<(), Error> {
        Self::owner(&env)?.require_auth();
        if per_tx_cap <= 0 || daily_cap < per_tx_cap {
            return Err(Error::InvalidAmount);
        }
        let s = env.storage().instance();
        s.set(&DataKey::PerTxCap, &per_tx_cap);
        s.set(&DataKey::DailyCap, &daily_cap);
        Ok(())
    }

    /// Owner reclaims unspent budget.
    pub fn withdraw(env: Env, amount: i128) -> Result<(), Error> {
        let owner = Self::owner(&env)?;
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        Self::token_client(&env).transfer(
            &env.current_contract_address(),
            &owner,
            &amount,
        );
        Ok(())
    }

    /// The agent pays a merchant. Reverts if any guardrail is violated.
    pub fn pay(env: Env, merchant: Address, amount: i128) -> Result<(), Error> {
        let s = env.storage().instance();
        let agent: Address = s.get(&DataKey::Agent).ok_or(Error::NotInitialized)?;
        agent.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let allowed: bool = s
            .get(&DataKey::Allowed(merchant.clone()))
            .unwrap_or(false);
        if !allowed {
            return Err(Error::MerchantNotAllowed);
        }
        let per_tx_cap: i128 = s.get(&DataKey::PerTxCap).unwrap();
        if amount > per_tx_cap {
            return Err(Error::PerTxCapExceeded);
        }
        let daily_cap: i128 = s.get(&DataKey::DailyCap).unwrap();
        let today = env.ledger().timestamp() / DAY_SECS;
        let (day, spent): (u64, i128) = s.get(&DataKey::DaySpend).unwrap_or((0, 0));
        let spent_today = if day == today { spent } else { 0 };
        if spent_today + amount > daily_cap {
            return Err(Error::DailyCapExceeded);
        }
        let token = Self::token_client(&env);
        if token.balance(&env.current_contract_address()) < amount {
            return Err(Error::InsufficientBalance);
        }

        token.transfer(&env.current_contract_address(), &merchant, &amount);
        s.set(&DataKey::DaySpend, &(today, spent_today + amount));
        env.events()
            .publish(("agentspend", "pay"), (merchant, amount));
        Ok(())
    }

    // ---- views (for dashboards / judges) ----

    pub fn config(env: Env) -> Result<(Address, Address, Address, i128, i128), Error> {
        let s = env.storage().instance();
        Ok((
            s.get(&DataKey::Owner).ok_or(Error::NotInitialized)?,
            s.get(&DataKey::Agent).unwrap(),
            s.get(&DataKey::Token).unwrap(),
            s.get(&DataKey::PerTxCap).unwrap(),
            s.get(&DataKey::DailyCap).unwrap(),
        ))
    }

    pub fn is_allowed(env: Env, merchant: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Allowed(merchant))
            .unwrap_or(false)
    }

    pub fn spent_today(env: Env) -> i128 {
        let today = env.ledger().timestamp() / DAY_SECS;
        let (day, spent): (u64, i128) = env
            .storage()
            .instance()
            .get(&DataKey::DaySpend)
            .unwrap_or((0, 0));
        if day == today {
            spent
        } else {
            0
        }
    }

    pub fn balance(env: Env) -> Result<i128, Error> {
        Ok(Self::token_client(&env).balance(&env.current_contract_address()))
    }

    // ---- helpers ----

    fn owner(env: &Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)
    }

    fn token_client(env: &Env) -> token::Client<'_> {
        let addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(env, &addr)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};
    use soroban_sdk::{token, Env};

    fn setup() -> (Env, VaultClient<'static>, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_700_000_000);
        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let merchant = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(owner.clone());
        let token_addr = sac.address();
        token::StellarAssetClient::new(&env, &token_addr).mint(&owner, &10_000);
        let vault_id = env.register(Vault, ());
        let vault = VaultClient::new(&env, &vault_id);
        vault.init(&owner, &agent, &token_addr, &100, &250);
        vault.deposit(&1_000);
        vault.set_allowed(&merchant, &true);
        (env, vault, owner, agent, merchant)
    }

    #[test]
    fn allowed_payment_goes_through() {
        let (_env, vault, _o, _a, merchant) = setup();
        vault.pay(&merchant, &100);
        assert_eq!(vault.spent_today(), 100);
        assert_eq!(vault.balance(), 900);
    }

    #[test]
    fn per_tx_cap_blocks() {
        let (_env, vault, _o, _a, merchant) = setup();
        assert_eq!(
            vault.try_pay(&merchant, &101),
            Err(Ok(Error::PerTxCapExceeded))
        );
    }

    #[test]
    fn daily_cap_blocks() {
        let (_env, vault, _o, _a, merchant) = setup();
        vault.pay(&merchant, &100);
        vault.pay(&merchant, &100);
        assert_eq!(
            vault.try_pay(&merchant, &100),
            Err(Ok(Error::DailyCapExceeded))
        );
        vault.pay(&merchant, &50); // exactly at cap is fine
        assert_eq!(vault.spent_today(), 250);
    }

    #[test]
    fn daily_cap_resets_next_day() {
        let (env, vault, _o, _a, merchant) = setup();
        vault.pay(&merchant, &100);
        vault.pay(&merchant, &100);
        vault.pay(&merchant, &50);
        env.ledger().set_timestamp(1_700_000_000 + DAY_SECS);
        assert_eq!(vault.spent_today(), 0);
        vault.pay(&merchant, &100);
    }

    #[test]
    fn non_allowlisted_merchant_blocks() {
        let (env, vault, _o, _a, _m) = setup();
        let stranger = Address::generate(&env);
        assert_eq!(
            vault.try_pay(&stranger, &10),
            Err(Ok(Error::MerchantNotAllowed))
        );
    }
}
