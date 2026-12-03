import { email, required, useGetIdentity, useRecordContext } from "ra-core";
import { AutocompleteArrayInput } from "@/components/admin/autocomplete-array-input";
import { BooleanInput } from "@/components/admin/boolean-input";
import { SelectInput } from "@/components/admin/select-input";
import { TextInput } from "@/components/admin/text-input";

import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Sale } from "../types";

const ROLE_CHOICES = [
  { id: "admin", name: "resources.sales.roles.admin" },
  { id: "contributor", name: "resources.sales.roles.contributor" },
  { id: "viewer", name: "resources.sales.roles.viewer" },
];

export function SalesInputs() {
  const { identity } = useGetIdentity();
  const record = useRecordContext<Sale>();
  const { dealPillars } = useConfigurationContext();
  return (
    <div className="space-y-4 w-full">
      <TextInput source="first_name" validate={required()} helperText={false} />
      <TextInput source="last_name" validate={required()} helperText={false} />
      <TextInput
        source="email"
        validate={[required(), email()]}
        helperText={false}
      />
      <SelectInput
        source="role"
        choices={ROLE_CHOICES}
        defaultValue="contributor"
        disabled={record?.id === identity?.id}
        helperText={false}
      />
      {dealPillars.length > 0 ? (
        <AutocompleteArrayInput
          source="pillars"
          choices={dealPillars}
          optionText="label"
          optionValue="value"
          helperText={false}
        />
      ) : (
        <TextInput
          source="pillars"
          format={(value?: string[]) => (value ?? []).join(", ")}
          parse={(value: string) =>
            value
              .split(",")
              .map((part) => part.trim())
              .filter(Boolean)
          }
          helperText={false}
        />
      )}
      <BooleanInput
        source="disabled"
        readOnly={record?.id === identity?.id}
        helperText={false}
      />
    </div>
  );
}
