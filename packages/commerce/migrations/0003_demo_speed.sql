ALTER TABLE "orders" ADD COLUMN "demo_speed" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "demo_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "demo_minutes" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_demo_valid" CHECK ("orders"."demo_speed" in (1, 2, 5) and "orders"."demo_minutes" >= 0);