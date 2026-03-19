// SPDX-License-Identifier: Apache-2.0
/*

  Copyright 2025 ZeroEx Intl.

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.

*/

/**
 * @notice OrderBook 合约（独立不可升级版本，与 OrderBookUpgradeable 业务逻辑一致）
 * @dev 基于 OrderBookUpgradeable.sol 生成，使用构造函数 + Ownable/ReentrancyGuard，无 UUPS
 * 使用说明见 ORDERBOOK_NOTICE.md
 */

pragma solidity ^0.8.0;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title OrderBook - ETH 和 ERC20 代币之间的限价订单簿（独立合约）
/// @notice 支持创建买单/卖单、撮合交易、订单管理；与 OrderBookUpgradeable 逻辑一致，不可升级
contract OrderBook is ReentrancyGuard, Ownable {
    using SafeERC20 for IERC20;

    // ============ 枚举 ============

    /// @notice 订单类型
    enum OrderType {
        BUY,  // 用 ETH 买 Token
        SELL  // 用 Token 卖出获得 ETH
    }

    /// @notice 订单状态
    enum OrderStatus {
        ACTIVE,      // 活跃
        FILLED,      // 完全成交
        CANCELLED,   // 已取消
        EXPIRED      // 已过期
    }

    // ============ 结构体 ============

    /// @notice 订单结构
    struct Order {
        uint256 orderId;           // 订单唯一 ID
        address maker;             // 订单创建者
        address token;             // ERC20 代币地址
        OrderType orderType;       // BUY 或 SELL
        uint256 price;             // 价格（1 token 需要多少 wei 的 ETH）
        uint256 amount;            // 代币数量
        uint256 filledAmount;      // 已成交数量
        uint256 timestamp;         // 创建时间
        OrderStatus status;        // 订单状态
    }

    // ============ 状态变量 ============

    /// @notice 合约暂停状态
    bool public paused;

    /// @notice 订单计数器
    uint256 public orderCounter;

    /// @notice 订单 ID => 订单信息
    mapping(uint256 => Order) public orders;

    /// @notice 用户地址 => 订单 ID 列表
    mapping(address => uint256[]) public userOrders;

    /// @notice 允许交易的 Token 地址映射
    mapping(address => bool) public allowedTokens;

    /// @notice 允许交易的 Token 地址列表
    address[] public allowedTokensList;

    /// @notice Token 地址 => Token 精度（小数位数）
    mapping(address => uint8) public tokenDecimals;

    /// @notice Token 地址 => 价格 => 订单 ID 列表 (用于快速查找同一价格的订单)
    mapping(address => mapping(uint256 => uint256[])) public buyOrdersByPrice;
    mapping(address => mapping(uint256 => uint256[])) public sellOrdersByPrice;

    /// @notice Token 地址 => 买单价格列表 (按从高到低排序)
    mapping(address => uint256[]) public buyPrices;
    /// @notice Token 地址 => 卖单价格列表 (按从低到高排序)
    mapping(address => uint256[]) public sellPrices;

    /// @notice Token 地址 => 价格 => 是否已存在于价格列表中
    mapping(address => mapping(uint256 => bool)) public buyPriceExists;
    mapping(address => mapping(uint256 => bool)) public sellPriceExists;

    /// @notice Token 地址 => 买单 ID 列表
    mapping(address => uint256[]) public buyOrderIds;

    /// @notice Token 地址 => 卖单 ID 列表
    mapping(address => uint256[]) public sellOrderIds;

    // ============ 事件 ============

    event OrderCreated(
        uint256 indexed orderId,
        address indexed maker,
        address indexed token,
        OrderType orderType,
        uint256 price,
        uint256 amount,
        uint256 timestamp
    );

    event OrderFilled(
        uint256 indexed orderId,
        address indexed taker,
        uint256 fillAmount,
        uint256 remainingAmount,
        uint256 timestamp
    );

    event OrderFullyFilled(
        uint256 indexed orderId,
        uint256 timestamp
    );

    event OrderCancelled(
        uint256 indexed orderId,
        address indexed maker,
        uint256 refundedAmount,
        uint256 timestamp
    );

    event TokenAdded(
        address indexed token,
        uint256 timestamp
    );

    event TokenRemoved(
        address indexed token,
        uint256 timestamp
    );

    // ============ 错误 ============

    error InvalidAmount();
    error InvalidPrice();
    error InvalidToken();
    error InsufficientETH();
    error TransferFailed();
    error InsufficientTokenBalance();
    error InsufficientTokenAllowance();
    error OrderNotFound();
    error OrderNotActive();
    error UnauthorizedCancellation();
    error InvalidFillAmount();
    error OrderAlreadyFilled();
    error NotOwner();
    error TokenAlreadyAllowed();
    error TokenNotAllowed();
    error ContractPaused();
    error ContractNotPaused();

    // ============ 构造函数 ============

    /// @notice 构造函数
    /// @param initialTokens 初始允许交易的 Token 地址列表
    constructor(address[] memory initialTokens) Ownable(msg.sender) {
        paused = false;
        orderCounter = 0;
        for (uint256 i = 0; i < initialTokens.length; i++) {
            _addToken(initialTokens[i]);
        }
    }

    // ============ 修饰符 ============

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    modifier whenPaused() {
        if (!paused) revert ContractNotPaused();
        _;
    }

    modifier allowedToken(address token) {
        if (!allowedTokens[token]) revert InvalidToken();
        _;
    }

    modifier validOrder(uint256 orderId) {
        if (orderId == 0 || orderId > orderCounter) revert OrderNotFound();
        _;
    }

    // ============ 外部函数 ============

    /// @notice 添加允许交易的 Token
    /// @param token ERC20 代币地址
    function addToken(address token) external payable onlyOwner {
        uint256 requiredFee = 100 ether;
        if (msg.value < requiredFee) revert InsufficientETH();
        (bool success, ) = owner().call{value: msg.value}("");
        if (!success) revert TransferFailed();
        _addToken(token);
    }

    /// @notice 移除允许交易的 Token
    function removeToken(address token) external onlyOwner {
        if (!allowedTokens[token]) revert TokenNotAllowed();
        allowedTokens[token] = false;
        for (uint256 i = 0; i < allowedTokensList.length; i++) {
            if (allowedTokensList[i] == token) {
                allowedTokensList[i] = allowedTokensList[allowedTokensList.length - 1];
                allowedTokensList.pop();
                break;
            }
        }
        emit TokenRemoved(token, block.timestamp);
    }

    function getAllowedTokensCount() external view returns (uint256) {
        return allowedTokensList.length;
    }

    function getAllowedTokens() external view returns (address[] memory) {
        return allowedTokensList;
    }

    function isTokenAllowed(address token) external view returns (bool) {
        return allowedTokens[token];
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
    }

    function unpause() external onlyOwner whenPaused {
        paused = false;
    }

    // ============ 内部函数 ============

    function _addToken(address token) internal {
        if (token == address(0)) revert InvalidToken();
        if (allowedTokens[token]) revert TokenAlreadyAllowed();
        uint8 decimals;
        try IERC20Metadata(token).decimals() returns (uint8 _decimals) {
            decimals = _decimals;
        } catch {
            decimals = 18;
        }
        allowedTokens[token] = true;
        allowedTokensList.push(token);
        tokenDecimals[token] = decimals;
        emit TokenAdded(token, block.timestamp);
    }

    function _insertBuyPrice(address token, uint256 price) internal {
        if (buyPriceExists[token][price]) return;
        uint256[] storage prices = buyPrices[token];
        uint256 insertIndex = 0;
        while (insertIndex < prices.length && prices[insertIndex] > price) {
            insertIndex++;
        }
        prices.push(0);
        for (uint256 i = prices.length - 1; i > insertIndex; i--) {
            prices[i] = prices[i - 1];
        }
        prices[insertIndex] = price;
        buyPriceExists[token][price] = true;
    }

    function _insertSellPrice(address token, uint256 price) internal {
        if (sellPriceExists[token][price]) return;
        uint256[] storage prices = sellPrices[token];
        uint256 insertIndex = 0;
        while (insertIndex < prices.length && prices[insertIndex] < price) {
            insertIndex++;
        }
        prices.push(0);
        for (uint256 i = prices.length - 1; i > insertIndex; i--) {
            prices[i] = prices[i - 1];
        }
        prices[insertIndex] = price;
        sellPriceExists[token][price] = true;
    }

    function _removeBuyPrice(address token, uint256 price) internal {
        if (!buyPriceExists[token][price]) return;
        uint256[] storage prices = buyPrices[token];
        uint256 removeIndex = 0;
        while (removeIndex < prices.length && prices[removeIndex] != price) {
            removeIndex++;
        }
        if (removeIndex < prices.length) {
            for (uint256 i = removeIndex; i < prices.length - 1; i++) {
                prices[i] = prices[i + 1];
            }
            prices.pop();
            buyPriceExists[token][price] = false;
        }
    }

    function _removeSellPrice(address token, uint256 price) internal {
        if (!sellPriceExists[token][price]) return;
        uint256[] storage prices = sellPrices[token];
        uint256 removeIndex = 0;
        while (removeIndex < prices.length && prices[removeIndex] != price) {
            removeIndex++;
        }
        if (removeIndex < prices.length) {
            for (uint256 i = removeIndex; i < prices.length - 1; i++) {
                prices[i] = prices[i + 1];
            }
            prices.pop();
            sellPriceExists[token][price] = false;
        }
    }

    function _removeOrderFromPriceMapping(
        address token,
        uint256 price,
        uint256 orderId,
        OrderType orderType
    ) internal {
        if (orderType == OrderType.BUY) {
            uint256[] storage ordersAtPrice = buyOrdersByPrice[token][price];
            uint256 removeIndex = ordersAtPrice.length;
            for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                if (ordersAtPrice[i] == orderId) {
                    removeIndex = i;
                    break;
                }
            }
            if (removeIndex < ordersAtPrice.length) {
                ordersAtPrice[removeIndex] = ordersAtPrice[ordersAtPrice.length - 1];
                ordersAtPrice.pop();
                bool hasActiveOrders = false;
                for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                    if (orders[ordersAtPrice[i]].status == OrderStatus.ACTIVE) {
                        hasActiveOrders = true;
                        break;
                    }
                }
                if (!hasActiveOrders) _removeBuyPrice(token, price);
            }
        } else {
            uint256[] storage ordersAtPrice = sellOrdersByPrice[token][price];
            uint256 removeIndex = ordersAtPrice.length;
            for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                if (ordersAtPrice[i] == orderId) {
                    removeIndex = i;
                    break;
                }
            }
            if (removeIndex < ordersAtPrice.length) {
                ordersAtPrice[removeIndex] = ordersAtPrice[ordersAtPrice.length - 1];
                ordersAtPrice.pop();
                bool hasActiveOrders = false;
                for (uint256 i = 0; i < ordersAtPrice.length; i++) {
                    if (orders[ordersAtPrice[i]].status == OrderStatus.ACTIVE) {
                        hasActiveOrders = true;
                        break;
                    }
                }
                if (!hasActiveOrders) _removeSellPrice(token, price);
            }
        }
    }

    /// @notice 创建买单（用 ETH 购买 Token）
    function createBuyOrder(
        address token,
        uint256 price,
        uint256 amount
    ) external payable nonReentrant whenNotPaused allowedToken(token) returns (uint256 orderId) {
        if (token == address(0)) revert InvalidToken();
        if (price == 0) revert InvalidPrice();
        if (amount == 0) revert InvalidAmount();

        uint8 decimals = tokenDecimals[token];
        uint256 decimalsFactor = 10 ** decimals;
        uint256 requiredETH = (price * amount) / decimalsFactor;
        if (requiredETH == 0) revert InvalidAmount();
        if (msg.value < requiredETH) revert InsufficientETH();

        orderId = ++orderCounter;
        orders[orderId] = Order({
            orderId: orderId,
            maker: msg.sender,
            token: token,
            orderType: OrderType.BUY,
            price: price,
            amount: amount,
            filledAmount: 0,
            timestamp: block.timestamp,
            status: OrderStatus.ACTIVE
        });

        userOrders[msg.sender].push(orderId);
        buyOrderIds[token].push(orderId);
        buyOrdersByPrice[token][price].push(orderId);
        _insertBuyPrice(token, price);

        if (msg.value > requiredETH) {
            (bool success, ) = msg.sender.call{value: msg.value - requiredETH}("");
            require(success, "ETH refund failed");
        }

        emit OrderCreated(orderId, msg.sender, token, OrderType.BUY, price, amount, block.timestamp);
    }

    /// @notice 创建卖单（用 Token 换取 ETH）- 支持 Permit 机制
    function createSellOrder(
        address token,
        uint256 price,
        uint256 amount,
        bytes calldata permit
    ) external nonReentrant whenNotPaused allowedToken(token) returns (uint256 orderId) {
        if (token == address(0)) revert InvalidToken();
        if (price == 0) revert InvalidPrice();
        if (amount == 0) revert InvalidAmount();

        IERC20 tokenContract = IERC20(token);
        if (tokenContract.balanceOf(msg.sender) < amount) revert InsufficientTokenBalance();

        if (permit.length > 0) {
            address contractAddr = address(this);
            assembly {
                let ptr := mload(0x40)
                mstore8(add(ptr, 0x00), 0xd5)
                mstore8(add(ptr, 0x01), 0x05)
                mstore8(add(ptr, 0x02), 0xac)
                mstore8(add(ptr, 0x03), 0xcf)
                mstore(add(ptr, 0x04), caller())
                mstore(add(ptr, 0x24), contractAddr)
                mstore(add(ptr, 0x44), amount)
                mstore(add(ptr, 0x64), 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)
                let r_val := calldataload(add(permit.offset, 0x00))
                let s_val := calldataload(add(permit.offset, 0x20))
                let v_val := byte(0, calldataload(add(permit.offset, 0x40)))
                mstore(add(ptr, 0x84), v_val)
                mstore(add(ptr, 0xa4), r_val)
                mstore(add(ptr, 0xc4), s_val)
                let result := call(gas(), token, 0, ptr, 0xe4, 0, 0)
                if iszero(result) {
                    returndatacopy(0, 0, returndatasize())
                    revert(0, returndatasize())
                }
            }
        } else {
            if (IERC20(token).allowance(msg.sender, address(this)) < amount) revert InsufficientTokenAllowance();
        }

        tokenContract.safeTransferFrom(msg.sender, address(this), amount);

        orderId = ++orderCounter;
        orders[orderId] = Order({
            orderId: orderId,
            maker: msg.sender,
            token: token,
            orderType: OrderType.SELL,
            price: price,
            amount: amount,
            filledAmount: 0,
            timestamp: block.timestamp,
            status: OrderStatus.ACTIVE
        });

        userOrders[msg.sender].push(orderId);
        sellOrderIds[token].push(orderId);
        sellOrdersByPrice[token][price].push(orderId);
        _insertSellPrice(token, price);

        emit OrderCreated(orderId, msg.sender, token, OrderType.SELL, price, amount, block.timestamp);
    }

    /// @notice 撮合交易（吃单）- 支持 Permit 机制
    function fillOrder(
        uint256 orderId,
        uint256 fillAmount,
        bytes calldata permit
    ) external payable nonReentrant whenNotPaused validOrder(orderId) returns (uint256 executedAmount) {
        Order storage order = orders[orderId];
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();
        if (fillAmount == 0) revert InvalidFillAmount();

        uint256 remainingAmount = order.amount - order.filledAmount;
        executedAmount = fillAmount > remainingAmount ? remainingAmount : fillAmount;
        if (executedAmount == 0) revert OrderAlreadyFilled();

        uint256 requiredAsset = (order.price * executedAmount) / (10 ** tokenDecimals[order.token]);

        if (order.orderType == OrderType.BUY) {
            IERC20 tokenContract = IERC20(order.token);
            if (tokenContract.balanceOf(msg.sender) < executedAmount) revert InsufficientTokenBalance();

            if (permit.length > 0) {
                address contractAddr = address(this);
                address orderToken = order.token;
                assembly {
                    let ptr := mload(0x40)
                    mstore8(add(ptr, 0x00), 0xd5)
                    mstore8(add(ptr, 0x01), 0x05)
                    mstore8(add(ptr, 0x02), 0xac)
                    mstore8(add(ptr, 0x03), 0xcf)
                    mstore(add(ptr, 0x04), caller())
                    mstore(add(ptr, 0x24), contractAddr)
                    mstore(add(ptr, 0x44), executedAmount)
                    mstore(add(ptr, 0x64), 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)
                    let r_val := calldataload(add(permit.offset, 0x00))
                    let s_val := calldataload(add(permit.offset, 0x20))
                    let v_val := byte(0, calldataload(add(permit.offset, 0x40)))
                    mstore(add(ptr, 0x84), v_val)
                    mstore(add(ptr, 0xa4), r_val)
                    mstore(add(ptr, 0xc4), s_val)
                    let result := call(gas(), orderToken, 0, ptr, 0xe4, 0, 0)
                    if iszero(result) {
                        returndatacopy(0, 0, returndatasize())
                        revert(0, returndatasize())
                    }
                }
            } else {
                if (tokenContract.allowance(msg.sender, address(this)) < executedAmount) revert InsufficientTokenAllowance();
            }

            tokenContract.safeTransferFrom(msg.sender, order.maker, executedAmount);
            (bool success, ) = msg.sender.call{value: requiredAsset}("");
            require(success, "ETH transfer to taker failed");
        } else {
            if (msg.value < requiredAsset) revert InsufficientETH();
            IERC20(order.token).safeTransfer(msg.sender, executedAmount);
            (bool success, ) = order.maker.call{value: requiredAsset}("");
            require(success, "ETH transfer to maker failed");
            if (msg.value > requiredAsset) {
                (success, ) = msg.sender.call{value: msg.value - requiredAsset}("");
                require(success, "ETH refund failed");
            }
        }

        order.filledAmount += executedAmount;
        remainingAmount = order.amount - order.filledAmount;

        emit OrderFilled(orderId, msg.sender, executedAmount, remainingAmount, block.timestamp);

        if (remainingAmount == 0) {
            order.status = OrderStatus.FILLED;
            emit OrderFullyFilled(orderId, block.timestamp);
            if (order.orderType == OrderType.BUY) {
                _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.BUY);
            } else {
                _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.SELL);
            }
        }
    }

    /// @notice 取消订单
    function cancelOrder(uint256 orderId) external nonReentrant whenNotPaused validOrder(orderId) {
        Order storage order = orders[orderId];
        if (order.maker != msg.sender) revert UnauthorizedCancellation();
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();

        uint256 remainingAmount = order.amount - order.filledAmount;
        uint256 refundedAmount = 0;

        if (order.orderType == OrderType.BUY) {
            uint8 decimals = tokenDecimals[order.token];
            uint256 decimalsFactor = 10 ** decimals;
            refundedAmount = (order.price * remainingAmount) / decimalsFactor;
            (bool success, ) = order.maker.call{value: refundedAmount}("");
            require(success, "ETH refund failed");
        } else {
            refundedAmount = remainingAmount;
            IERC20(order.token).safeTransfer(order.maker, remainingAmount);
        }

        order.status = OrderStatus.CANCELLED;
        if (order.orderType == OrderType.BUY) {
            _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.BUY);
        } else {
            _removeOrderFromPriceMapping(order.token, order.price, orderId, OrderType.SELL);
        }
        emit OrderCancelled(orderId, order.maker, refundedAmount, block.timestamp);
    }

    // ============ 查询函数 ============

    function getOrders(uint256[] calldata orderIds) external view returns (Order[] memory) {
        Order[] memory result = new Order[](orderIds.length);
        for (uint256 i = 0; i < orderIds.length; i++) {
            result[i] = orders[orderIds[i]];
        }
        return result;
    }

    function getOrder(uint256 orderId) external view validOrder(orderId) returns (Order memory) {
        return orders[orderId];
    }

    function calculateFillCost(
        uint256 orderId,
        uint256 fillAmount
    ) external view validOrder(orderId) returns (uint256 requiredAsset) {
        Order memory order = orders[orderId];
        uint256 remainingAmount = order.amount - order.filledAmount;
        uint256 executedAmount = fillAmount > remainingAmount ? remainingAmount : fillAmount;
        uint8 decimals = tokenDecimals[order.token];
        uint256 decimalsFactor = 10 ** decimals;
        requiredAsset = (order.price * executedAmount) / decimalsFactor;
    }

    function getRemainingAmount(uint256 orderId) external view validOrder(orderId) returns (uint256) {
        Order memory order = orders[orderId];
        return order.amount - order.filledAmount;
    }

    function getBuyOrderIdsByToken(address token) external view allowedToken(token) returns (uint256[] memory) {
        return buyOrderIds[token];
    }

    function getSellOrderIdsByToken(address token) external view allowedToken(token) returns (uint256[] memory) {
        return sellOrderIds[token];
    }

    function getActiveBuyOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = buyPrices[token];
        uint256[] memory allOrderIds = new uint256[](0);
        for (uint256 i = 0; i < prices.length; i++) {
            uint256 price = prices[i];
            uint256[] storage ordersAtPrice = buyOrdersByPrice[token][price];
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                uint256 orderId = ordersAtPrice[j];
                Order storage order = orders[orderId];
                if (order.status == OrderStatus.ACTIVE) {
                    uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                    for (uint256 k = 0; k < allOrderIds.length; k++) temp[k] = allOrderIds[k];
                    temp[allOrderIds.length] = orderId;
                    allOrderIds = temp;
                }
            }
        }
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) endIndex = allOrderIds.length;
        if (startIndex >= endIndex) return new Order[](0);
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) result[i - startIndex] = orders[allOrderIds[i]];
        return result;
    }

    function getActiveSellOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = sellPrices[token];
        uint256[] memory allOrderIds = new uint256[](0);
        for (uint256 i = 0; i < prices.length; i++) {
            uint256 price = prices[i];
            uint256[] storage ordersAtPrice = sellOrdersByPrice[token][price];
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                uint256 orderId = ordersAtPrice[j];
                Order storage order = orders[orderId];
                if (order.status == OrderStatus.ACTIVE) {
                    uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                    for (uint256 k = 0; k < allOrderIds.length; k++) temp[k] = allOrderIds[k];
                    temp[allOrderIds.length] = orderId;
                    allOrderIds = temp;
                }
            }
        }
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) endIndex = allOrderIds.length;
        if (startIndex >= endIndex) return new Order[](0);
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) result[i - startIndex] = orders[allOrderIds[i]];
        return result;
    }

    function getAllBuyOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = buyPrices[token];
        uint256[] memory allOrderIds = new uint256[](0);
        for (uint256 i = 0; i < prices.length; i++) {
            uint256[] storage ordersAtPrice = buyOrdersByPrice[token][prices[i]];
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                for (uint256 k = 0; k < allOrderIds.length; k++) temp[k] = allOrderIds[k];
                temp[allOrderIds.length] = ordersAtPrice[j];
                allOrderIds = temp;
            }
        }
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) endIndex = allOrderIds.length;
        if (startIndex >= endIndex) return new Order[](0);
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) result[i - startIndex] = orders[allOrderIds[i]];
        return result;
    }

    function getAllSellOrdersByToken(
        address token,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage prices = sellPrices[token];
        uint256[] memory allOrderIds = new uint256[](0);
        for (uint256 i = 0; i < prices.length; i++) {
            uint256[] storage ordersAtPrice = sellOrdersByPrice[token][prices[i]];
            for (uint256 j = 0; j < ordersAtPrice.length; j++) {
                uint256[] memory temp = new uint256[](allOrderIds.length + 1);
                for (uint256 k = 0; k < allOrderIds.length; k++) temp[k] = allOrderIds[k];
                temp[allOrderIds.length] = ordersAtPrice[j];
                allOrderIds = temp;
            }
        }
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > allOrderIds.length) endIndex = allOrderIds.length;
        if (startIndex >= endIndex) return new Order[](0);
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) result[i - startIndex] = orders[allOrderIds[i]];
        return result;
    }

    function getOrdersByUser(
        address maker,
        OrderType orderType,
        uint256 offset,
        uint256 limit
    ) external view returns (Order[] memory) {
        uint256[] storage userOrderIds = userOrders[maker];
        uint256[] memory validOrderIds = new uint256[](0);
        for (uint256 i = 0; i < userOrderIds.length; i++) {
            uint256 orderId = userOrderIds[i];
            Order storage order = orders[orderId];
            if (order.status != OrderStatus.CANCELLED &&
                (orderType == OrderType.BUY && order.orderType == OrderType.BUY ||
                 orderType == OrderType.SELL && order.orderType == OrderType.SELL)) {
                uint256[] memory temp = new uint256[](validOrderIds.length + 1);
                for (uint256 k = 0; k < validOrderIds.length; k++) temp[k] = validOrderIds[k];
                temp[validOrderIds.length] = orderId;
                validOrderIds = temp;
            }
        }
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > validOrderIds.length) endIndex = validOrderIds.length;
        if (startIndex >= endIndex) return new Order[](0);
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) result[i - startIndex] = orders[validOrderIds[i]];
        return result;
    }

    function getOrdersByTokenAndUser(
        address token,
        address maker,
        OrderType orderType,
        uint256 offset,
        uint256 limit
    ) external view allowedToken(token) returns (Order[] memory) {
        uint256[] storage userOrderIds = userOrders[maker];
        uint256[] memory validOrderIds = new uint256[](0);
        for (uint256 i = 0; i < userOrderIds.length; i++) {
            uint256 orderId = userOrderIds[i];
            Order storage order = orders[orderId];
            if (order.token == token &&
                order.status != OrderStatus.CANCELLED &&
                (orderType == OrderType.BUY && order.orderType == OrderType.BUY ||
                 orderType == OrderType.SELL && order.orderType == OrderType.SELL)) {
                uint256[] memory temp = new uint256[](validOrderIds.length + 1);
                for (uint256 k = 0; k < validOrderIds.length; k++) temp[k] = validOrderIds[k];
                temp[validOrderIds.length] = orderId;
                validOrderIds = temp;
            }
        }
        uint256 startIndex = offset;
        uint256 endIndex = startIndex + limit;
        if (endIndex > validOrderIds.length) endIndex = validOrderIds.length;
        if (startIndex >= endIndex) return new Order[](0);
        Order[] memory result = new Order[](endIndex - startIndex);
        for (uint256 i = startIndex; i < endIndex; i++) result[i - startIndex] = orders[validOrderIds[i]];
        return result;
    }

    receive() external payable {}
}
