#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Bytes,
    BytesN, Env, String, Symbol, TryFromVal, Vec,
};

/// OpenZeppelin stellar-accounts v0.8.0 ContextRuleType
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContextRuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
    CreateContractExternalRef(Address, String),
}

/// OpenZeppelin stellar-accounts v0.8.0 Signer
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Signer {
    Delegated(Address),
    External(Address, Bytes),
}

/// OpenZeppelin stellar-accounts v0.8.0 ContextRule
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContextRule {
    pub context_type: ContextRuleType,
    pub id: u32,
    pub name: String,
    pub policies: Vec<Address>,
    pub policy_ids: Vec<u32>,
    pub signer_ids: Vec<u32>,
    pub signers: Vec<Signer>,
    pub valid_until: Option<u32>,
}

/// Installation parameters for SwapGuardPolicy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapGuardAccountParams {
    pub daily_cap: i128,
    pub max_per_tx: i128,
    pub period_ledgers: u32,
}

/// Persistent state stored per (smart_account, context_rule_id).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapGuardData {
    pub daily_cap: i128,
    pub max_per_tx: i128,
    pub period_ledgers: u32,
    pub period_start_ledger: u32,
    pub spent_in_period: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Guard(Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SwapGuardError {
    NotInstalled = 1,
    InvalidInstallParams = 2,
    InvalidContext = 3,
    UnauthorizedMethod = 4,
    InvalidArgs = 5,
    ExceedsMaxPerTx = 6,
    ZeroMinAmountOut = 7,
    InvalidRecipient = 8,
    ExceedsDailyCap = 9,
}

#[contract]
pub struct SwapGuardPolicy;

#[contractimpl]
impl SwapGuardPolicy {
    /// Called by OpenZeppelin v0.8.0 Smart Account when attaching this policy to a context rule.
    pub fn install(
        env: Env,
        install_params: SwapGuardAccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        if install_params.max_per_tx <= 0
            || install_params.daily_cap <= 0
            || install_params.period_ledgers == 0
            || install_params.max_per_tx > install_params.daily_cap
        {
            panic_with_error!(&env, SwapGuardError::InvalidInstallParams);
        }

        let data = SwapGuardData {
            daily_cap: install_params.daily_cap,
            max_per_tx: install_params.max_per_tx,
            period_ledgers: install_params.period_ledgers,
            period_start_ledger: env.ledger().sequence(),
            spent_in_period: 0,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Guard(smart_account, context_rule.id), &data);
    }

    /// Called by OpenZeppelin v0.8.0 Smart Account when removing this policy or context rule.
    pub fn uninstall(env: Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        env.storage()
            .persistent()
            .remove(&DataKey::Guard(smart_account, context_rule.id));
    }

    /// Called by OpenZeppelin v0.8.0 Smart Account during `__check_auth` to enforce swap bounds.
    ///
    /// Expects `Context::Contract` calling `swap_exact_tokens_for_tokens(amount_in, amount_out_min, path, to, deadline)`.
    pub fn enforce(
        env: Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        let _ = authenticated_signers;

        let ContractContext {
            contract: _,
            fn_name,
            args,
        } = match context {
            Context::Contract(c) => c,
            _ => panic_with_error!(&env, SwapGuardError::InvalidContext),
        };

        if fn_name != Symbol::new(&env, "swap_exact_tokens_for_tokens") {
            panic_with_error!(&env, SwapGuardError::UnauthorizedMethod);
        }

        let amount_in_val = args
            .get(0)
            .unwrap_or_else(|| panic_with_error!(&env, SwapGuardError::InvalidArgs));
        let amount_out_min_val = args
            .get(1)
            .unwrap_or_else(|| panic_with_error!(&env, SwapGuardError::InvalidArgs));
        let to_val = args
            .get(3)
            .unwrap_or_else(|| panic_with_error!(&env, SwapGuardError::InvalidArgs));

        let amount_in = i128::try_from_val(&env, &amount_in_val)
            .unwrap_or_else(|_| panic_with_error!(&env, SwapGuardError::InvalidArgs));
        let amount_out_min = i128::try_from_val(&env, &amount_out_min_val)
            .unwrap_or_else(|_| panic_with_error!(&env, SwapGuardError::InvalidArgs));
        let to = Address::try_from_val(&env, &to_val)
            .unwrap_or_else(|_| panic_with_error!(&env, SwapGuardError::InvalidArgs));

        let key = DataKey::Guard(smart_account.clone(), context_rule.id);
        let mut data: SwapGuardData = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, SwapGuardError::NotInstalled));

        if amount_in <= 0 || amount_in > data.max_per_tx {
            panic_with_error!(&env, SwapGuardError::ExceedsMaxPerTx);
        }
        if amount_out_min <= 0 {
            panic_with_error!(&env, SwapGuardError::ZeroMinAmountOut);
        }
        if to != smart_account {
            panic_with_error!(&env, SwapGuardError::InvalidRecipient);
        }

        let current_ledger = env.ledger().sequence();
        if current_ledger.saturating_sub(data.period_start_ledger) >= data.period_ledgers {
            data.spent_in_period = 0;
            data.period_start_ledger = current_ledger;
        }

        let new_spent = data
            .spent_in_period
            .checked_add(amount_in)
            .unwrap_or_else(|| panic_with_error!(&env, SwapGuardError::ExceedsDailyCap));
        if new_spent > data.daily_cap {
            panic_with_error!(&env, SwapGuardError::ExceedsDailyCap);
        }

        data.spent_in_period = new_spent;
        env.storage().persistent().set(&key, &data);
    }

    /// View method to inspect current SwapGuardPolicy state for `(context_rule_id, smart_account)`.
    pub fn get_swap_guard_data(
        env: Env,
        context_rule_id: u32,
        smart_account: Address,
    ) -> SwapGuardData {
        env.storage()
            .persistent()
            .get(&DataKey::Guard(smart_account, context_rule_id))
            .unwrap_or_else(|| panic_with_error!(&env, SwapGuardError::NotInstalled))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        vec, IntoVal, Val,
    };

    fn make_rule(env: &Env, router: &Address, rule_id: u32) -> ContextRule {
        ContextRule {
            context_type: ContextRuleType::CallContract(router.clone()),
            id: rule_id,
            name: String::from_str(env, "agent-swap-guard"),
            policies: Vec::new(env),
            policy_ids: Vec::new(env),
            signer_ids: Vec::new(env),
            signers: Vec::new(env),
            valid_until: None,
        }
    }

    fn make_swap_context(
        env: &Env,
        router: &Address,
        fn_name: &str,
        amount_in: i128,
        amount_out_min: i128,
        to: &Address,
    ) -> Context {
        let path: Vec<Address> = Vec::new(env);
        let deadline: u64 = 1_800_000_000;
        let args: Vec<Val> = vec![
            env,
            amount_in.into_val(env),
            amount_out_min.into_val(env),
            path.into_val(env),
            to.into_val(env),
            deadline.into_val(env),
        ];
        Context::Contract(ContractContext {
            contract: router.clone(),
            fn_name: Symbol::new(env, fn_name),
            args,
        })
    }

    fn setup() -> (
        Env,
        SwapGuardPolicyClient<'static>,
        Address,
        Address,
        ContextRule,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 1000;
        });

        let contract_id = env.register(SwapGuardPolicy, ());
        let client = SwapGuardPolicyClient::new(&env, &contract_id);
        let smart_account = Address::generate(&env);
        let router = Address::generate(&env);
        let rule = make_rule(&env, &router, 2);

        client.install(
            &SwapGuardAccountParams {
                max_per_tx: 50_000_000,   // 5.0 XLM
                daily_cap: 100_000_000,   // 10.0 XLM
                period_ledgers: 17_280,
            },
            &rule,
            &smart_account,
        );

        (env, client, smart_account, router, rule)
    }

    #[test]
    fn test_valid_swap_passes_and_updates_spent() {
        let (env, client, smart_account, router, rule) = setup();
        let ctx = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            40_000_000,
            10_000_000,
            &smart_account,
        );
        let signers: Vec<Signer> = Vec::new(&env);

        client.enforce(&ctx, &signers, &rule, &smart_account);

        let data = client.get_swap_guard_data(&2, &smart_account);
        assert_eq!(data.spent_in_period, 40_000_000);
        assert_eq!(data.max_per_tx, 50_000_000);
        assert_eq!(data.daily_cap, 100_000_000);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #7)")]
    fn test_zero_min_amount_out_rejects() {
        let (env, client, smart_account, router, rule) = setup();
        let ctx = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            10_000_000,
            0,
            &smart_account,
        );
        client.enforce(&ctx, &Vec::new(&env), &rule, &smart_account);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #8)")]
    fn test_recipient_not_smart_account_rejects() {
        let (env, client, smart_account, router, rule) = setup();
        let attacker = Address::generate(&env);
        let ctx = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            10_000_000,
            5_000_000,
            &attacker,
        );
        client.enforce(&ctx, &Vec::new(&env), &rule, &smart_account);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #6)")]
    fn test_exceeds_max_per_tx_rejects() {
        let (env, client, smart_account, router, rule) = setup();
        let ctx = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            50_000_001,
            5_000_000,
            &smart_account,
        );
        client.enforce(&ctx, &Vec::new(&env), &rule, &smart_account);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #9)")]
    fn test_daily_cap_exceeded_rejects() {
        let (env, client, smart_account, router, rule) = setup();
        let signers: Vec<Signer> = Vec::new(&env);

        let ctx1 = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            50_000_000,
            5_000_000,
            &smart_account,
        );
        client.enforce(&ctx1, &signers, &rule, &smart_account);
        client.enforce(&ctx1, &signers, &rule, &smart_account);
        // 3rd swap of 10_000_000 pushes cumulative spent to 110_000_000 > 100_000_000
        let ctx2 = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            10_000_000,
            1_000_000,
            &smart_account,
        );
        client.enforce(&ctx2, &signers, &rule, &smart_account);
    }

    #[test]
    fn test_rolling_period_resets_after_period_ledgers() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 1000;
        });

        let contract_id = env.register(SwapGuardPolicy, ());
        let client = SwapGuardPolicyClient::new(&env, &contract_id);
        let smart_account = Address::generate(&env);
        let router = Address::generate(&env);
        let rule = make_rule(&env, &router, 2);

        client.install(
            &SwapGuardAccountParams {
                max_per_tx: 50_000_000,
                daily_cap: 100_000_000,
                period_ledgers: 100,
            },
            &rule,
            &smart_account,
        );

        let signers: Vec<Signer> = Vec::new(&env);
        let ctx = make_swap_context(
            &env,
            &router,
            "swap_exact_tokens_for_tokens",
            50_000_000,
            5_000_000,
            &smart_account,
        );
        client.enforce(&ctx, &signers, &rule, &smart_account);
        client.enforce(&ctx, &signers, &rule, &smart_account);
        assert_eq!(
            client.get_swap_guard_data(&2, &smart_account).spent_in_period,
            100_000_000
        );

        // Advance ledger past period_ledgers (1000 + 100 = 1100)
        env.ledger().with_mut(|li| {
            li.sequence_number = 1_100;
        });
        client.enforce(&ctx, &signers, &rule, &smart_account);
        assert_eq!(
            client.get_swap_guard_data(&2, &smart_account).spent_in_period,
            50_000_000
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #4)")]
    fn test_wrong_fn_name_rejects() {
        let (env, client, smart_account, router, rule) = setup();
        let ctx = make_swap_context(
            &env,
            &router,
            "remove_liquidity",
            10_000_000,
            5_000_000,
            &smart_account,
        );
        client.enforce(&ctx, &Vec::new(&env), &rule, &smart_account);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #1)")]
    fn test_uninstall_removes_storage() {
        let (_env, client, smart_account, _router, rule) = setup();
        client.uninstall(&rule, &smart_account);
        client.get_swap_guard_data(&2, &smart_account);
    }
}
