import { stripeStorage } from "./stripeStorage";
import { getUncachableStripeClient, getStripePublishableKey } from "./stripeClient";

export class StripeService {
  async createCustomer(email: string, userId: string) {
    const stripe = await getUncachableStripeClient();
    return stripe.customers.create({ email, metadata: { userId } });
  }

  async createCheckoutSession(
    customerId: string,
    priceId: string,
    successUrl: string,
    cancelUrl: string,
  ) {
    const stripe = await getUncachableStripeClient();
    return stripe.checkout.sessions.create({
      customer: customerId,
      payment_method_types: ["card"],
      line_items: [{ price: priceId, quantity: 1 }],
      mode: "payment",
      success_url: successUrl,
      cancel_url: cancelUrl,
    });
  }

  // Stripe's own page for cancelling, changing the card and downloading receipts.
  async createPortalSession(customerId: string, returnUrl: string) {
    const stripe = await getUncachableStripeClient();
    // Kurspal keeps its own portal settings, so this works without any dashboard setup.
    const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
    const configuration =
      data.find((c) => c.metadata?.app === "kurspal") ??
      (await stripe.billingPortal.configurations.create({
        business_profile: {
          privacy_policy_url: "https://kurspal.com/privacy",
          terms_of_service_url: "https://kurspal.com/terms",
        },
        features: {
          // Cancelling keeps Premium until the end of the time already paid for (or the trial).
          subscription_cancel: { enabled: true, mode: "at_period_end" },
          payment_method_update: { enabled: true },
          invoice_history: { enabled: true },
        },
        metadata: { app: "kurspal" },
      }));
    return stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl, configuration: configuration.id });
  }

  // Deleting a Stripe customer also cancels their subscriptions at once, so nobody is
  // charged for an account that no longer exists. Stripe keeps the past payment records.
  async deleteCustomer(customerId: string) {
    const stripe = await getUncachableStripeClient();
    try {
      await stripe.customers.del(customerId);
    } catch (err) {
      // Already deleted: nothing left to cancel.
      if ((err as { code?: string }).code !== "resource_missing") throw err;
    }
  }

  async getPublishableKey() {
    return getStripePublishableKey();
  }

  async getProduct(productId: string) {
    return stripeStorage.getProduct(productId);
  }

  async getSubscription(subscriptionId: string) {
    return stripeStorage.getSubscription(subscriptionId);
  }
}

export const stripeService = new StripeService();
