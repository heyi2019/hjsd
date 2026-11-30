from app.domain.options import OptionSet
from app.settings.field_definitions.catalog_seed import accounting_attribute_options, builtin_option_set_policy
from app.settings.options import schemas


def option_set_output(row: OptionSet) -> schemas.OptionSetOut:
    result = schemas.OptionSetOut.model_validate(row)
    if row.code == "FUND_FLOW_ACCOUNTING_ATTRIBUTE":
        return result.model_copy(update={
            "editable": False,
            "options": [schemas.OptionItem(**item) for item in accounting_attribute_options()],
        })
    _, fixed = builtin_option_set_policy()
    return result.model_copy(update={"editable": False}) if row.code in fixed else result
