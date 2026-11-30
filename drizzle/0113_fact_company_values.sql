-- D-547: a fact's value for one TSI company (TSI Canada, DebtNext, VetVantage) is a company value (`entity` scope), not
-- a line of business value. Values kept for those three lines become values for the company with the same name. UAS
-- (line LOAN_SERVICING) is left as it is: it reads TSI's values until the team says it keeps its own. A company value for
-- the same fact already there wins, so running this again moves nothing twice.
UPDATE `fact_values` SET `scope` = 'entity'
WHERE `scope` = 'line_of_business' AND `scope_id` IN ('TSI_CANADA', 'DEBTNEXT', 'VETVANTAGE')
  AND NOT EXISTS (SELECT 1 FROM `fact_values` v WHERE v.`fact_id` = `fact_values`.`fact_id` AND v.`scope` = 'entity' AND v.`scope_id` = `fact_values`.`scope_id`);
