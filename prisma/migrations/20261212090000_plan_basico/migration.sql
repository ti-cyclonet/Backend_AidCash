-- KIRI BÁSICO: prueba de 30 días (45 invitados) y ventana de novedades
ALTER TABLE "users" ADD COLUMN "prueba_basico_hasta" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "novedades_plan_visto_en" TIMESTAMP(3);
