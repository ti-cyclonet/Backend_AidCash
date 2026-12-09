-- Capullos de la racha (salvan un día sin entrar) y el resumen semanal de Kiri Coach
ALTER TABLE "users" ADD COLUMN "capullos_ganados" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN "capullos_semana" TEXT;
ALTER TABLE "users" ADD COLUMN "capullos_usados_semana" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN "capullo_ultimo_uso" DATE;

CREATE TABLE "resumenes_coach" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "semana" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "mensaje" TEXT NOT NULL,
    "consejo" TEXT,
    "datos" JSONB,
    "visto_en" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "resumenes_coach_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "resumenes_coach_user_id_semana_key" ON "resumenes_coach"("user_id", "semana");
ALTER TABLE "resumenes_coach" ADD CONSTRAINT "resumenes_coach_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
