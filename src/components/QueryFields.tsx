"use client";

import { Button, Form, Input, Space } from "antd";
import { useI18n } from "@/components/I18nProvider";

export type QueryField = { name: string; placeholder: string; width?: number };

export function QueryFields({ fields, onSearch }: { fields: QueryField[]; onSearch: (values: Record<string, string>) => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  return (
    <Form
      form={form}
      layout="vertical"
      size="middle"
      className="query-fields-mobile"
      onFinish={(values) => onSearch(values)}
      style={{ marginBottom: 12 }}
    >
      <div className="query-fields-grid">
        {fields.map((field) => (
          <Form.Item key={field.name} name={field.name} style={{ marginBottom: 8 }} className="query-fields-item">
            <Input allowClear placeholder={field.placeholder} />
          </Form.Item>
        ))}
      </div>
      <Form.Item style={{ marginBottom: 0 }}>
        <Space style={{ width: "100%" }} className="query-fields-actions">
          <Button type="primary" htmlType="submit" block className="query-fields-btn">
            {t("common.search", "查询")}
          </Button>
          <Button
            block
            className="query-fields-btn"
            onClick={() => {
              form.resetFields();
              onSearch({});
            }}
          >
            {t("common.reset", "重置")}
          </Button>
        </Space>
      </Form.Item>
    </Form>
  );
}
