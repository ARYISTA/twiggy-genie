ALTER TABLE "orders" ADD COLUMN "prep_minutes" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "travel_minutes" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "simulator_speed" double precision NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_simulation_valid" CHECK ("orders"."prep_minutes" > 0 and "orders"."travel_minutes" >= 0 and "orders"."simulator_speed" > 0);