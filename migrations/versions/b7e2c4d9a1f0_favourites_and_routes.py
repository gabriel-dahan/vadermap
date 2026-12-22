"""favourites and named routes

Revision ID: b7e2c4d9a1f0
Revises: 93525c0cc610
Create Date: 2026-12-22 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'b7e2c4d9a1f0'
down_revision = '93525c0cc610'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('users_favorites',
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('invader_id', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['invader_id'], ['invaders.id'], name='fk_users_favorites_invader_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_users_favorites_user_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'invader_id', name='pk_users_favorites')
    )
    op.create_table('routes',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('token', sa.String(length=32), nullable=False),
    sa.Column('name', sa.String(length=60), nullable=False),
    sa.Column('mode', sa.String(length=10), server_default='pedestrian', nullable=False),
    sa.Column('owner_id', sa.Integer(), nullable=True),
    sa.Column('version', sa.Integer(), server_default='1', nullable=False),
    sa.Column('created_at', sa.DateTime(), nullable=False),
    sa.Column('updated_at', sa.DateTime(), nullable=False),
    sa.ForeignKeyConstraint(['owner_id'], ['users.id'], name='fk_routes_owner_id', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id', name='pk_routes'),
    sa.UniqueConstraint('token', name='uq_routes_token')
    )
    op.create_table('route_stops',
    sa.Column('route_id', sa.Integer(), nullable=False),
    sa.Column('invader_id', sa.Integer(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('added_at', sa.DateTime(), nullable=True),
    sa.ForeignKeyConstraint(['invader_id'], ['invaders.id'], name='fk_route_stops_invader_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['route_id'], ['routes.id'], name='fk_route_stops_route_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('route_id', 'invader_id', name='pk_route_stops')
    )
    op.create_index('ix_route_stops_invader_id', 'route_stops', ['invader_id'])
    op.create_table('route_members',
    sa.Column('route_id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('joined_at', sa.DateTime(), nullable=True),
    sa.ForeignKeyConstraint(['route_id'], ['routes.id'], name='fk_route_members_route_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_route_members_user_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('route_id', 'user_id', name='pk_route_members')
    )
    op.create_index('ix_route_members_user_id', 'route_members', ['user_id'])
    op.create_table('route_done',
    sa.Column('route_id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('invader_id', sa.Integer(), nullable=False),
    sa.Column('kind', sa.String(length=10), nullable=False),
    sa.Column('date', sa.DateTime(), nullable=True),
    sa.ForeignKeyConstraint(['invader_id'], ['invaders.id'], name='fk_route_done_invader_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['route_id'], ['routes.id'], name='fk_route_done_route_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name='fk_route_done_user_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('route_id', 'user_id', 'invader_id', name='pk_route_done')
    )


def downgrade():
    op.drop_table('route_done')
    op.drop_index('ix_route_members_user_id', table_name='route_members')
    op.drop_table('route_members')
    op.drop_index('ix_route_stops_invader_id', table_name='route_stops')
    op.drop_table('route_stops')
    op.drop_table('routes')
    op.drop_table('users_favorites')
