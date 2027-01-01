-- Existing keys are deliberately left NULL (legacy broad access).
-- Newly issued keys require a validated, non-empty JSON list of API operations.
ALTER TABLE api_keys ADD COLUMN scopes TEXT;
