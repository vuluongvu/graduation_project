import { Role } from '../../common/enums/role.enum.js';
import { Roles } from './roles.decorator.js';

export function Auth(...roles: Role[]) {
  return Roles(...roles);
}
