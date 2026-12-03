import { useTranslate } from "ra-core";
import { useWatch } from "react-hook-form";
import { ArrayInput } from "@/components/admin/array-input";
import { AutocompleteArrayInput } from "@/components/admin/autocomplete-array-input";
import { SelectInput } from "@/components/admin/select-input";
import { SimpleFormIterator } from "@/components/admin/simple-form-iterator";
import { TextInput } from "@/components/admin/text-input";
import { Card, CardContent } from "@/components/ui/card";

import { GATEABLE_FIELDS } from "./stageGateRules";

const FIELD_CHOICES = GATEABLE_FIELDS.map((field) => ({
  id: field,
  name: field.replaceAll("_", " "),
}));

/** Settings for the mission model: the pillar list and per-stage required fields. */
type Validate = (
  items: { value: string; label: string }[] | undefined,
) => string | undefined;

export const SettingsMission = ({
  validatePillars,
}: {
  validatePillars: Validate;
}) => {
  const translate = useTranslate();
  const stages: { value: string; label: string }[] =
    useWatch({ name: "dealStages" }) ?? [];

  return (
    <Card id="mission">
      <CardContent className="space-y-4">
        <h2 className="text-xl font-semibold text-muted-foreground">
          {translate("crm.settings.mission.title", { _: "Mission" })}
        </h2>
        <h3 className="text-lg font-medium text-muted-foreground">
          {translate("crm.settings.mission.pillars", { _: "Pillars" })}
        </h3>
        <ArrayInput
          source="dealPillars"
          label={false}
          helperText={false}
          validate={validatePillars}
        >
          <SimpleFormIterator disableReordering disableClear>
            <TextInput source="label" label={false} />
          </SimpleFormIterator>
        </ArrayInput>
        <h3 className="text-lg font-medium text-muted-foreground">
          {translate("crm.settings.mission.stage_gates", {
            _: "Required fields to enter a stage",
          })}
        </h3>
        <ArrayInput source="stageGateRules" label={false} helperText={false}>
          <SimpleFormIterator inline disableReordering disableClear>
            <SelectInput
              source="stage"
              choices={stages}
              optionText="label"
              optionValue="value"
              label={false}
              helperText={false}
            />
            <AutocompleteArrayInput
              source="fields"
              choices={FIELD_CHOICES}
              label={false}
              helperText={false}
              className="flex-1"
            />
          </SimpleFormIterator>
        </ArrayInput>
      </CardContent>
    </Card>
  );
};
