const { z } = require('zod');

const emailSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
  z
    .string({
      required_error: 'El correo es obligatorio.',
      invalid_type_error: 'El correo debe ser un texto válido.',
    })
    .max(254, 'El correo admite como máximo 254 caracteres.')
    .email('El correo no tiene un formato válido.'),
);

const passwordSchema = z
  .string({
    required_error: 'La contraseña es obligatoria.',
    invalid_type_error: 'La contraseña debe ser un texto válido.',
  })
  .min(8, 'La contraseña debe tener al menos 8 caracteres.')
  .max(72, 'La contraseña admite como máximo 72 caracteres.');

const registerSchema = z
  .object({
    nombre: z
      .string({
        invalid_type_error: 'El nombre debe ser un texto válido.',
      })
      .trim()
      .max(80, 'El nombre admite como máximo 80 caracteres.')
      .optional()
      .nullable(),
    email: emailSchema,
    password: passwordSchema,
    confirmPassword: passwordSchema,
    consent: z
      .boolean({
        required_error: 'Debes aceptar las condiciones para crear la cuenta.',
      })
      .refine((value) => value === true, {
        message: 'Debes aceptar las condiciones para crear la cuenta.',
      }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Las contraseñas no coinciden.',
    path: ['confirmPassword'],
  });

const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

module.exports = { registerSchema, loginSchema };
