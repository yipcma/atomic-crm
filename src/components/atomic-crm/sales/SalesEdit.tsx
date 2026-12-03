import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { KeyRound } from "lucide-react";
import {
  useDataProvider,
  useEditController,
  useNotify,
  useRecordContext,
  useRedirect,
  useTranslate,
} from "ra-core";
import type { SubmitHandler } from "react-hook-form";
import { SimpleForm } from "@/components/admin/simple-form";
import { CancelButton } from "@/components/admin/cancel-button";
import { SaveButton } from "@/components/admin/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

import type { CrmDataProvider } from "../providers/types";
import type { Sale, SalesFormData } from "../types";
import { ShareLinkDialog } from "../misc/ShareLinkDialog";
import { getSalesErrorNotification } from "./salesErrorNotification";
import { SalesInputs } from "./SalesInputs";

function EditToolbar() {
  return (
    <div className="flex justify-end gap-4">
      <CancelButton />
      <SaveButton />
    </div>
  );
}

export function SalesEdit() {
  const { record } = useEditController();

  const dataProvider = useDataProvider<CrmDataProvider>();
  const notify = useNotify();
  const redirect = useRedirect();
  const translate = useTranslate();

  const { mutate } = useMutation({
    mutationKey: ["signup"],
    mutationFn: async (data: SalesFormData) => {
      if (!record) {
        throw new Error(
          translate("resources.sales.edit.record_not_found", {
            _: "Record not found",
          }),
        );
      }
      return dataProvider.salesUpdate(record.id, data);
    },
    onSuccess: () => {
      redirect("/sales");
      notify("resources.sales.edit.success", {
        messageArgs: {
          _: "User updated successfully",
        },
      });
    },
    onError: (error) => {
      const { message, args } = getSalesErrorNotification(
        error,
        "resources.sales.edit.error",
      );
      notify(message, {
        type: "error",
        messageArgs: { ...args, _: "An error occurred. Please try again." },
      });
    },
  });

  const onSubmit: SubmitHandler<SalesFormData> = async (data) => {
    mutate(data);
  };

  return (
    <div className="max-w-lg w-full mx-auto mt-8">
      <Card>
        <CardContent>
          <SimpleForm
            toolbar={<EditToolbar />}
            onSubmit={onSubmit as SubmitHandler<any>}
            record={record}
          >
            <SaleEditTitle />
            <SalesInputs />
            <AdminResetPasswordButton />
          </SimpleForm>
        </CardContent>
      </Card>
    </div>
  );
}

const SaleEditTitle = () => {
  const record = useRecordContext<Sale>();
  const translate = useTranslate();
  if (!record) return null;
  return (
    <h2 className="text-lg font-semibold mb-4">
      {translate("resources.sales.edit.title", {
        name: `${record.first_name} ${record.last_name}`,
      })}
    </h2>
  );
};

const AdminResetPasswordButton = () => {
  const record = useRecordContext<Sale>();
  const dataProvider = useDataProvider<CrmDataProvider>();
  const notify = useNotify();
  const translate = useTranslate();
  const [resetUrl, setResetUrl] = useState<string | null>(null);

  const { mutate, isPending } = useMutation({
    mutationFn: async () => {
      if (!record) throw new Error("No record");
      return dataProvider.updatePassword(record.id);
    },
    onSuccess: (result) => {
      if (result.emailed) {
        notify("resources.sales.edit.reset_email_sent", {
          type: "success",
          messageArgs: { _: "Password reset email sent to the user." },
        });
      } else if (result.url) {
        setResetUrl(result.url);
      }
    },
    onError: () => {
      notify("resources.sales.edit.reset_error", {
        type: "error",
        messageArgs: { _: "Could not reset the password." },
      });
    },
  });

  if (!record) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => mutate()}
        disabled={isPending}
        className="w-fit"
      >
        <KeyRound />
        {translate("resources.sales.edit.reset_password", {
          _: "Send password reset",
        })}
      </Button>
      <ShareLinkDialog
        open={resetUrl != null}
        onClose={() => setResetUrl(null)}
        title={translate("resources.sales.edit.reset_title", {
          _: "Password reset link",
        })}
        description={translate("resources.sales.edit.reset_desc", {
          _: "Share this link with the user so they can set a new password.",
        })}
        url={resetUrl ?? ""}
      />
    </>
  );
};
