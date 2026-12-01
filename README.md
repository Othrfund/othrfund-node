# @othrfund/sdk

The Othrfund API client for TypeScript and JavaScript. ESM, no dependencies, Node.js 20 or later.

```sh
npm install @othrfund/sdk
```

```ts
import { Othrfund } from "@othrfund/sdk";

const othrfund = new Othrfund(); // reads OTHRFUND_API_KEY
const referral = await othrfund.referrals.create({
  external_id: "crm-1042",
  company: { name: "Acme Ltd", country: "GB" },
  contact: { name: "Jane Doe", email: "jane@acme.example" },
});
```

Webhooks: `verifyWebhook(rawBody, headers, secret)` checks the Standard Webhooks signature and returns the event.

Documentation: https://developer.othrfund.com/docs

This repository is a mirror of the SDK in Othrfund's developer platform. Issues are welcome; changes are made upstream and published here.
