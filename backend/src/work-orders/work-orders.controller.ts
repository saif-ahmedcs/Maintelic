import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { RequestUser } from '../auth/interfaces/request-user.interface';
import { mapPaginated } from '../common/pagination/paginate';
import { PaginationQueryDto } from '../common/pagination/pagination-query.dto';
import { RoleName } from '../users/entities/role.entity';
import { UsersService } from '../users/users.service';
import { AssigneeResponseDto } from './dto/assignee-response.dto';
import { AssignWorkOrderDto } from './dto/assign-work-order.dto';
import { BlockWorkOrderDto } from './dto/block-work-order.dto';
import { CompleteWorkOrderDto } from './dto/complete-work-order.dto';
import { CreateWorkOrderDto } from './dto/create-work-order.dto';
import { WorkOrderQueryDto } from './dto/work-order-query.dto';
import { WorkOrderResponseDto } from './dto/work-order-response.dto';
import { WorkOrdersService } from './work-orders.service';

@ApiTags('work-orders')
@ApiBearerAuth('access-token')
@Controller('work-orders')
@UseGuards(RolesGuard)
export class WorkOrdersController {
  constructor(
    private readonly workOrdersService: WorkOrdersService,
    private readonly usersService: UsersService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List work orders (paginated)',
    description:
      "Filter by assetId + status=COMPLETED to get that asset's maintenance history.",
  })
  @ApiOkResponse({
    description: 'Paginated list of work orders',
    type: WorkOrderResponseDto,
    isArray: true,
  })
  async findAll(@Query() query: WorkOrderQueryDto) {
    const result = await this.workOrdersService.findAll(query);
    return mapPaginated(result, (workOrder) =>
      WorkOrderResponseDto.fromEntity(workOrder),
    );
  }

  @Get('assignees')
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR)
  @ApiOperation({
    summary:
      'List users a work order can be assigned to (ADMIN, SUPERVISOR; paginated)',
    description:
      'Backs the assignee picker and assignee names on work order screens. ' +
      'Returns only active users holding an ADMIN, SUPERVISOR or TECHNICIAN ' +
      'role, and only their id, name and email. Roles and account state are ' +
      'not returned or filterable; user administration stays on the ' +
      'ADMIN-only /users endpoints.',
  })
  @ApiOkResponse({ type: AssigneeResponseDto, isArray: true })
  async findAssignees(@Query() query: PaginationQueryDto) {
    const result = await this.usersService.findAssignablePaginated(query);
    return mapPaginated(result, (user) => AssigneeResponseDto.fromEntity(user));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single work order by id' })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.findOne(id),
    );
  }

  @Post()
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR, RoleName.TECHNICIAN)
  @ApiOperation({ summary: 'Manually create a work order' })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  async create(
    @Body() dto: CreateWorkOrderDto,
    @CurrentUser() user: RequestUser,
  ) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.create(dto, user),
    );
  }

  @Patch(':id/assign')
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR, RoleName.TECHNICIAN)
  @ApiOperation({
    summary:
      'Assign a work order to self or another user (OPEN/ASSIGNED; ADMIN and SUPERVISOR can also reassign IN_PROGRESS/BLOCKED)',
    description:
      'The assignee must exist, be active and hold an ADMIN, SUPERVISOR or TECHNICIAN role. ' +
      'Reassigning an IN_PROGRESS or BLOCKED work order keeps its status.',
  })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  @ApiNotFoundResponse({
    description: 'Work order or assignee does not exist',
  })
  @ApiConflictResponse({
    description:
      'Work order is not in a status that can be assigned, or the assignee is deactivated or has no eligible role',
  })
  async assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignWorkOrderDto,
    @CurrentUser() user: RequestUser,
  ) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.assign(id, dto, user),
    );
  }

  @Patch(':id/start')
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR, RoleName.TECHNICIAN)
  @ApiOperation({ summary: 'Move a work order to IN_PROGRESS' })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  @ApiConflictResponse({ description: 'Illegal status transition' })
  async start(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.start(id, user),
    );
  }

  @Patch(':id/block')
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR, RoleName.TECHNICIAN)
  @ApiOperation({
    summary:
      'Block a work order with a reason (IN_PROGRESS only; ADMIN, SUPERVISOR, or the assigned TECHNICIAN)',
  })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  @ApiConflictResponse({ description: 'Illegal status transition' })
  async block(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BlockWorkOrderDto,
    @CurrentUser() user: RequestUser,
  ) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.block(id, dto, user),
    );
  }

  @Patch(':id/cancel')
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR)
  @ApiOperation({ summary: 'Cancel a work order (ADMIN, SUPERVISOR)' })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  @ApiConflictResponse({ description: 'Illegal status transition' })
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.cancel(id, user),
    );
  }

  @Patch(':id/complete')
  @Roles(RoleName.ADMIN, RoleName.SUPERVISOR, RoleName.TECHNICIAN)
  @ApiOperation({
    summary: 'Complete a work order',
    description:
      'Atomic: locks and decrements each consumed spare part, writes inventory_transactions, sets status=COMPLETED, resets the asset to OPERATIONAL, advances the maintenance plan if any, and writes matching audit entries — all in one transaction. Insufficient stock on any part rolls back everything.',
  })
  @ApiOkResponse({ type: WorkOrderResponseDto })
  @ApiConflictResponse({
    description:
      'Illegal status transition, or insufficient stock on a requested part',
  })
  async complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteWorkOrderDto,
    @CurrentUser() user: RequestUser,
  ) {
    return WorkOrderResponseDto.fromEntity(
      await this.workOrdersService.complete(id, dto, user),
    );
  }
}
