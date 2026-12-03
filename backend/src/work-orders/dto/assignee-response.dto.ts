import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';

/**
 * The only user fields a work order screen needs to offer and label an
 * assignee. Deliberately excludes roles, account state, timestamps and
 * anything credential-related (compare UserResponseDto, which is ADMIN-only).
 */
export class AssigneeResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true })
  name: string | null;

  @ApiProperty({
    description: 'Used as the display label when the user has no name',
  })
  email: string;

  static fromEntity(
    user: Pick<User, 'id' | 'name' | 'email'>,
  ): AssigneeResponseDto {
    const dto = new AssigneeResponseDto();
    dto.id = user.id;
    dto.name = user.name;
    dto.email = user.email;
    return dto;
  }
}
